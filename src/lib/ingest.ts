import { createHash } from "node:crypto";
import { withWorkspace, type Sql } from "./db";
import { enqueue } from "./jobs";
import { VERIFY_SET_SQL } from "./issues";

export type StackFrame = { filename?: string | null; function?: string | null; lineno?: number | null; colno?: number | null; in_app?: boolean | null };

export type DeploymentInfo = {
  externalId: string;
  status: "building" | "ready" | "error" | "canceled";
  commitSha?: string | null;
  commitMessage?: string | null;
  branch?: string | null;
  author?: string | null;
  environment: string;
  url?: string | null;
  promoted?: boolean; // started serving production now, possibly long after it was built
};

/** Provider-independent event. Every source (Sentry, Vercel, checks, demo) produces these. */
export type NormalizedEvent = {
  source: string; // sentry | vercel | check | demo
  kind: "error" | "deployment" | "check" | "issue_state";
  externalId: string; // dedupe key within source
  fingerprint?: string; // groups errors into issues
  title: string;
  message?: string | null;
  level?: string | null;
  environment?: string | null;
  occurredAt: Date;
  culprit?: string | null;
  stack?: StackFrame[] | null;
  url?: string | null; // link back to the source of truth
  deployment?: DeploymentInfo;
  severity?: "low" | "medium" | "high" | "critical";
  payload?: Record<string, unknown>;
  isDemo?: boolean;
  /** issue_state only: the provider says the error happened again (at `lastSeen`, if it told us). */
  recurrence?: boolean;
  lastSeen?: Date | null;
};

export type IngestTarget = { workspaceId: string; projectId: string };
export type IngestResult = { duplicate: boolean; issueId?: string; deploymentId?: string; issueCreated?: boolean; reopened?: boolean };

const MAX_PAYLOAD = 64 * 1024;

/** Default fingerprint when the provider has none: type + normalized message + top in-app frame. */
export function fingerprintOf(e: NormalizedEvent): string {
  const msg = (e.message ?? e.title)
    .replace(/\b[0-9a-f]{8,}\b/gi, "<hex>")
    .replace(/\d+/g, "<n>")
    .slice(0, 300);
  const top = e.stack?.filter((f) => f.in_app !== false).at(-1);
  return "fp:" + createHash("sha1").update([e.source, e.title.split(":")[0], msg, top?.filename ?? "", top?.function ?? ""].join("|")).digest("hex");
}

export function severityFor(level: string | null | undefined): "low" | "medium" | "high" | "critical" {
  switch ((level ?? "error").toLowerCase()) {
    case "fatal":
      return "critical";
    case "error":
      return "medium";
    default:
      return "low";
  }
}

/** PostgreSQL rejects NUL characters and broken surrogate pairs; one of them would lose the whole event. */
export function cleanText<T>(v: T): T {
  if (typeof v === "string") return v.replaceAll("\0", "").toWellFormed() as T;
  if (Array.isArray(v)) return v.map(cleanText) as T;
  if (v && typeof v === "object" && !(v instanceof Date)) return Object.fromEntries(Object.entries(v).map(([k, x]) => [cleanText(k), cleanText(x)])) as T;
  return v;
}

function trimPayload(p: Record<string, unknown> | undefined) {
  const s = JSON.stringify(p ?? {});
  return s.length <= MAX_PAYLOAD ? s : JSON.stringify({ truncated: true, size: s.length });
}

/**
 * The common pipeline after verification + normalization:
 * associate → dedupe → store → update issue/deployment → enqueue analysis/verification.
 * Runs as the tenant role, so RLS also guards ingestion.
 */
export async function ingest(target: IngestTarget, events: NormalizedEvent[]): Promise<IngestResult[]> {
  return withWorkspace(target.workspaceId, async (sql) => {
    const out: IngestResult[] = [];
    for (const e of events) out.push(await ingestOne(sql, target, cleanText(e)));
    return out;
  });
}

async function ingestOne(sql: Sql, t: IngestTarget, e: NormalizedEvent): Promise<IngestResult> {
  const inserted = await sql.query<{ id: string }>(
    `INSERT INTO events(workspace_id, project_id, source, kind, external_id, title, message, level, environment, payload, occurred_at, is_demo)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (project_id, source, external_id) DO NOTHING RETURNING id`,
    [t.workspaceId, t.projectId, e.source, e.kind, e.externalId, e.title.slice(0, 500), e.message?.slice(0, 4000) ?? null, e.level ?? null, e.environment ?? null, trimPayload(e.payload), e.occurredAt, e.isDemo ?? false],
  );
  if (!inserted.length) return { duplicate: true };
  const eventId = inserted[0].id;

  if (e.kind === "deployment" && e.deployment) {
    const deploymentId = await upsertDeployment(sql, t, e);
    await sql.query(`UPDATE events SET deployment_id=$2 WHERE id=$1`, [eventId, deploymentId]);
    return { duplicate: false, deploymentId };
  }

  if (e.kind === "error") {
    const r = await upsertIssue(sql, t, e);
    await sql.query(`UPDATE events SET issue_id=$2 WHERE id=$1`, [eventId, r.issueId]);
    if (r.issueCreated || r.reopened) await queueDiagnosis(sql, t.workspaceId, r.issueId, r.issueCreated ? "auto_new" : "auto_regression");
    return { duplicate: false, ...r };
  }

  // check recoveries / provider state changes: attach to the issue for the timeline
  if (e.fingerprint) {
    const [issue] = await sql.query<ExistingIssue>(`SELECT ${EXISTING} FROM issues WHERE project_id=$1 AND fingerprint=$2 FOR UPDATE`, [t.projectId, e.fingerprint]);
    if (!issue) return { duplicate: false };
    await sql.query(`UPDATE events SET issue_id=$2 WHERE id=$1`, [eventId, issue.id]);
    const reopened = e.kind === "issue_state" && (await applyProviderState(sql, issue, e));
    if (reopened) await queueDiagnosis(sql, t.workspaceId, issue.id, "auto_regression");
    return { duplicate: false, issueId: issue.id, reopened };
  }
  return { duplicate: false };
}

export const queueDiagnosis = (sql: Sql, workspaceId: string, issueId: string, trigger: "auto_new" | "auto_regression") =>
  enqueue(sql, { kind: "diagnose_issue", workspaceId, payload: { issueId, trigger }, dedupeKey: `diagnose:${issueId}` });

type ExistingIssue = { id: string; status: string; verification: string; verify_started_at: Date | null; resolved_at: Date | null; severity: string; occurrences: number };
const EXISTING = "id, status, verification, verify_started_at, resolved_at, severity, occurrences";

const ESCALATE_AT = 100;

/** What an error at `at` does to an issue that looked fixed: null when it changes nothing. */
function recurrence(i: ExistingIssue, at: Date) {
  if (i.status === "resolved") return { verification: "none", note: `The error occurred again at ${at.toISOString()} after this issue was resolved.` };
  if (i.verification === "pending" && i.verify_started_at && at >= new Date(i.verify_started_at))
    return { verification: "failed", note: `The error occurred again at ${at.toISOString()} after the fix was deployed.` };
  return null;
}

/**
 * Sentry's "issue" webhooks: no occurrence is counted (the "error" webhook reports the same one), but they can prove
 * that the error is back. Many Sentry plans never send "error" webhooks, so this is the only signal there.
 */
async function applyProviderState(sql: Sql, issue: ExistingIssue, e: NormalizedEvent) {
  const since = issue.status === "resolved" ? issue.resolved_at : issue.verify_started_at;
  const seenAfter = Boolean(e.lastSeen && since && e.lastSeen >= new Date(since));
  if (!e.recurrence && !seenAfter) return false;
  const at = seenAfter ? e.lastSeen! : e.occurredAt;
  const r = recurrence(issue, at);
  if (!r) return false;
  await sql.query(
    `UPDATE issues SET status='reopened', verification=$2, verification_note=$3, verify_after=NULL, resolution=NULL, resolved_at=NULL, last_seen=greatest(last_seen, $4) WHERE id=$1`,
    [issue.id, r.verification, r.note, at],
  );
  return true;
}

async function upsertIssue(sql: Sql, t: IngestTarget, e: NormalizedEvent) {
  const fp = e.fingerprint ?? fingerprintOf(e);
  const find = () => sql.query<ExistingIssue>(`SELECT ${EXISTING} FROM issues WHERE project_id=$1 AND fingerprint=$2 FOR UPDATE`, [t.projectId, fp]);
  const stack = e.stack?.length ? JSON.stringify(e.stack.slice(-60)) : null;

  let [existing] = await find();
  if (!existing) {
    // deterministic deploy correlation: latest ready production deploy within 2h before first occurrence
    const [dep] = await sql.query<{ id: string }>(
      `SELECT id FROM deployments WHERE project_id=$1 AND status='ready' AND environment='production'
         AND ready_at <= $2 AND ready_at > $2::timestamptz - interval '2 hours' ORDER BY ready_at DESC LIMIT 1`,
      [t.projectId, e.occurredAt],
    );
    const [row] = await sql.query<{ id: string }>(
      `INSERT INTO issues(workspace_id, project_id, fingerprint, source, title, message, culprit, stack, level, severity, environment, external_url, first_seen, last_seen, first_deployment_id, is_demo)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13,$14,$15) ON CONFLICT (project_id, fingerprint) DO NOTHING RETURNING id`,
      [t.workspaceId, t.projectId, fp, e.source, e.title.slice(0, 500), e.message ?? null, e.culprit ?? null, stack, e.level ?? "error", e.severity ?? severityFor(e.level), e.environment ?? null, e.url ?? null, e.occurredAt, dep?.id ?? null, e.isDemo ?? false],
    );
    if (row) return { issueId: row.id, issueCreated: true, reopened: false };
    // another event of the same issue was stored at the same moment: this one is the next occurrence
    [existing] = await find();
  }

  // Sentry reports the first occurrence twice, as "issue created" and as "error": count it once, in either order
  const counted = e.source === "sentry" && (await isFirstOccurrenceTwin(sql, existing.id, e));
  // recurrence: resolved → reopened; during verification observation → verification failed
  const back = counted ? null : recurrence(existing, e.occurredAt);
  const occurrences = existing.occurrences + (counted ? 0 : 1);
  // deterministic escalation for very frequent issues: one step, once
  const order = ["low", "medium", "high", "critical"];
  const level = order.indexOf(existing.severity);
  const sev = existing.occurrences < ESCALATE_AT && occurrences >= ESCALATE_AT && level < 2 ? order[level + 1] : existing.severity;

  await sql.query(
    `UPDATE issues SET occurrences = $7,
       last_seen = greatest(last_seen, $2), first_seen = least(first_seen, $2),
       message = coalesce($3, message), culprit = coalesce($4, culprit), stack = coalesce($5::jsonb, stack),
       external_url = coalesce($6, external_url), severity = $8 WHERE id = $1`,
    [existing.id, e.occurredAt, e.message ?? null, e.culprit ?? null, stack, e.url ?? null, occurrences, sev],
  );
  if (back)
    await sql.query(`UPDATE issues SET status='reopened', verification=$2, verification_note=$3, verify_after=NULL, resolution=NULL, resolved_at=NULL WHERE id=$1`, [existing.id, back.verification, back.note]);
  return { issueId: existing.id, issueCreated: false, reopened: Boolean(back) };
}

/**
 * shortcut: matched by time (Sentry's firstSeen is the first event's time; 5 s of slack), so a burst inside
 * those seconds can be undercounted by one. Compare event ids if Sentry ever sends one with "issue created".
 */
async function isFirstOccurrenceTwin(sql: Sql, issueId: string, e: NormalizedEvent) {
  const near = (pattern: string) =>
    sql.query(`SELECT 1 FROM events WHERE issue_id=$1 AND source='sentry' AND external_id LIKE $2 AND occurred_at BETWEEN $3::timestamptz - interval '5 seconds' AND $3::timestamptz + interval '5 seconds' LIMIT 1`, [issueId, pattern, e.occurredAt]);
  if (e.externalId.startsWith("issue:")) return (await near("event:%")).length > 0;
  return (await near("issue:%:created")).length > 0 && (await near("event:%")).length === 0;
}

async function upsertDeployment(sql: Sql, t: IngestTarget, e: NormalizedEvent): Promise<string> {
  const d = e.deployment!;
  const [before] = await sql.query<{ ready_at: Date | null }>(`SELECT ready_at FROM deployments WHERE project_id=$1 AND source=$2 AND external_id=$3 FOR UPDATE`, [t.projectId, e.source, d.externalId]);
  const [row] = await sql.query<{ id: string; status: string; ready_at: Date | null; environment: string }>(
    `INSERT INTO deployments(workspace_id, project_id, source, external_id, status, commit_sha, commit_message, branch, author, environment, url, created_at, ready_at, is_demo)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12, CASE WHEN $5='ready' THEN $12::timestamptz END, $13)
     ON CONFLICT (project_id, source, external_id) DO UPDATE SET
       status = CASE WHEN deployments.status IN ('ready','error','canceled') AND EXCLUDED.status = 'building' THEN deployments.status ELSE EXCLUDED.status END,
       commit_sha = coalesce(EXCLUDED.commit_sha, deployments.commit_sha),
       commit_message = coalesce(EXCLUDED.commit_message, deployments.commit_message),
       branch = coalesce(EXCLUDED.branch, deployments.branch),
       author = coalesce(EXCLUDED.author, deployments.author),
       url = coalesce(EXCLUDED.url, deployments.url),
       environment = CASE WHEN EXCLUDED.environment = 'production' THEN 'production' ELSE deployments.environment END,
       ready_at = CASE WHEN $14 THEN EXCLUDED.ready_at ELSE coalesce(deployments.ready_at, EXCLUDED.ready_at) END
     RETURNING id, status, ready_at, environment`,
    [t.workspaceId, t.projectId, e.source, d.externalId, d.status, d.commitSha ?? null, d.commitMessage?.slice(0, 1000) ?? null, d.branch ?? null, d.author ?? null, d.environment, d.url ?? null, e.occurredAt, e.isDemo ?? false, d.promoted ?? false],
  );
  if (row.status === "ready" && row.environment === "production" && row.ready_at) {
    await startVerificationAfterDeploy(sql, t, new Date(row.ready_at), before?.ready_at ?? null);
  }
  return row.id;
}

/**
 * A production deploy after a reported fix starts the observation window. If this same deployment had already started
 * it when its build finished (`startedAt`) and only now goes live, the window starts again from now.
 */
async function startVerificationAfterDeploy(sql: Sql, t: IngestTarget, readyAt: Date, startedAt: Date | null) {
  const issues = await sql.query<{ id: string }>(
    `UPDATE issues i SET ${VERIFY_SET_SQL.replaceAll("$START", "$2::timestamptz")}
     FROM workspaces w
     WHERE w.id = i.workspace_id AND i.project_id=$1 AND i.status='fix_in_progress'
       AND (i.verification IN ('none','failed','inconclusive') OR (i.verification='pending' AND i.verify_started_at = $3 AND i.verify_started_at < $2))
       AND i.fix_reported_at <= $2
     RETURNING i.id, i.verify_after`,
    [t.projectId, readyAt, startedAt],
  );
  for (const i of issues as Array<{ id: string; verify_after: Date }>) {
    await enqueue(sql, { kind: "verify_issue", workspaceId: t.workspaceId, payload: { issueId: i.id }, runAt: new Date(i.verify_after), dedupeKey: `verify:${i.id}` });
  }
}
