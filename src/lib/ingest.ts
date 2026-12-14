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
    for (const e of events) out.push(await ingestOne(sql, target, e));
    return out;
  });
}

async function ingestOne(sql: Sql, t: IngestTarget, e: NormalizedEvent): Promise<IngestResult> {
  const inserted = await sql.query<{ id: string }>(
    `INSERT INTO events(workspace_id, project_id, source, kind, external_id, title, message, level, environment, payload, occurred_at, is_demo)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)
     ON CONFLICT (workspace_id, source, external_id) DO NOTHING RETURNING id`,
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
    if (r.issueCreated || r.reopened) {
      await enqueue(sql, {
        kind: "diagnose_issue",
        workspaceId: t.workspaceId,
        payload: { issueId: r.issueId, trigger: r.issueCreated ? "auto_new" : "auto_regression" },
        dedupeKey: `diagnose:${r.issueId}`,
      });
    }
    return { duplicate: false, ...r };
  }

  // check recoveries / provider state changes: attach to the issue for the timeline, no state change
  if (e.fingerprint) {
    const [issue] = await sql.query<{ id: string }>(`SELECT id FROM issues WHERE project_id=$1 AND fingerprint=$2`, [t.projectId, e.fingerprint]);
    if (issue) await sql.query(`UPDATE events SET issue_id=$2 WHERE id=$1`, [eventId, issue.id]);
    return { duplicate: false, issueId: issue?.id };
  }
  return { duplicate: false };
}

async function upsertIssue(sql: Sql, t: IngestTarget, e: NormalizedEvent) {
  const fp = e.fingerprint ?? fingerprintOf(e);
  const [existing] = await sql.query<{ id: string; status: string; verification: string; verify_started_at: Date | null; severity: string; occurrences: number }>(
    `SELECT id, status, verification, verify_started_at, severity, occurrences FROM issues WHERE project_id=$1 AND fingerprint=$2 FOR UPDATE`,
    [t.projectId, fp],
  );
  const stack = e.stack?.length ? JSON.stringify(e.stack.slice(-60)) : null;

  if (!existing) {
    // deterministic deploy correlation: latest ready production deploy within 2h before first occurrence
    const [dep] = await sql.query<{ id: string }>(
      `SELECT id FROM deployments WHERE project_id=$1 AND status='ready' AND environment='production'
         AND ready_at <= $2 AND ready_at > $2::timestamptz - interval '2 hours' ORDER BY ready_at DESC LIMIT 1`,
      [t.projectId, e.occurredAt],
    );
    const [row] = await sql.query<{ id: string }>(
      `INSERT INTO issues(workspace_id, project_id, fingerprint, source, title, message, culprit, stack, level, severity, environment, external_url, first_seen, last_seen, first_deployment_id, is_demo)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$13,$14,$15) RETURNING id`,
      [t.workspaceId, t.projectId, fp, e.source, e.title.slice(0, 500), e.message ?? null, e.culprit ?? null, stack, e.level ?? "error", e.severity ?? severityFor(e.level), e.environment ?? null, e.url ?? null, e.occurredAt, dep?.id ?? null, e.isDemo ?? false],
    );
    return { issueId: row.id, issueCreated: true, reopened: false };
  }

  // recurrence: resolved → reopened; during verification observation → verification failed
  let status = existing.status;
  let verification = existing.verification;
  let note: string | null = null;
  let reopened = false;
  if (existing.status === "resolved") {
    status = "reopened";
    verification = "none";
    reopened = true;
  } else if (existing.verification === "pending" && existing.verify_started_at && e.occurredAt >= new Date(existing.verify_started_at)) {
    status = "reopened";
    verification = "failed";
    note = `The error occurred again at ${e.occurredAt.toISOString()} after the fix was deployed.`;
    reopened = true;
  }
  const occurrences = existing.occurrences + 1;
  // deterministic escalation for very frequent issues
  const order = ["low", "medium", "high", "critical"];
  const sev = occurrences >= 100 && order.indexOf(existing.severity) < 2 ? order[order.indexOf(existing.severity) + 1] : existing.severity;

  await sql.query(
    `UPDATE issues SET occurrences = occurrences + 1,
       last_seen = greatest(last_seen, $2), first_seen = least(first_seen, $2),
       message = coalesce($3, message), culprit = coalesce($4, culprit), stack = coalesce($5::jsonb, stack),
       external_url = coalesce($6, external_url), status = $7, verification = $8,
       verification_note = coalesce($9, verification_note), severity = $10,
       resolution = CASE WHEN $11 THEN NULL ELSE resolution END,
       resolved_at = CASE WHEN $11 THEN NULL ELSE resolved_at END
     WHERE id = $1`,
    [existing.id, e.occurredAt, e.message ?? null, e.culprit ?? null, stack, e.url ?? null, status, verification, note, sev, reopened],
  );
  return { issueId: existing.id, issueCreated: false, reopened };
}

async function upsertDeployment(sql: Sql, t: IngestTarget, e: NormalizedEvent): Promise<string> {
  const d = e.deployment!;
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
       ready_at = coalesce(deployments.ready_at, EXCLUDED.ready_at)
     RETURNING id, status, ready_at, environment`,
    [t.workspaceId, t.projectId, e.source, d.externalId, d.status, d.commitSha ?? null, d.commitMessage?.slice(0, 1000) ?? null, d.branch ?? null, d.author ?? null, d.environment, d.url ?? null, e.occurredAt, e.isDemo ?? false],
  );
  if (row.status === "ready" && row.environment === "production" && row.ready_at) {
    await startVerificationAfterDeploy(sql, t, new Date(row.ready_at));
  }
  return row.id;
}

/** A production deploy after a reported fix starts the observation window. */
async function startVerificationAfterDeploy(sql: Sql, t: IngestTarget, readyAt: Date) {
  const issues = await sql.query<{ id: string }>(
    `UPDATE issues i SET ${VERIFY_SET_SQL.replaceAll("$START", "$2::timestamptz")}
     FROM workspaces w
     WHERE w.id = i.workspace_id AND i.project_id=$1 AND i.status='fix_in_progress'
       AND i.verification IN ('none','failed') AND i.fix_reported_at <= $2
     RETURNING i.id, i.verify_after`,
    [t.projectId, readyAt],
  );
  for (const i of issues as Array<{ id: string; verify_after: Date }>) {
    await enqueue(sql, { kind: "verify_issue", workspaceId: t.workspaceId, payload: { issueId: i.id }, runAt: new Date(i.verify_after), dedupeKey: `verify:${i.id}` });
  }
}
