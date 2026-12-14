import { z } from "zod";
import { withWorkspace, type Sql } from "./db";
import { audit } from "./audit";
import { AppError, notFound } from "./errors";
import { enqueue } from "./jobs";
import { tx, type Ctx } from "./workspaces";
import type { StackFrame } from "./ingest";

/**
 * Observation window for verification: the workspace minimum, or 3× the issue's mean time between
 * occurrences (capped at 7 days), so a once-a-day error isn't "verified" by a quiet half hour.
 * Used in UPDATE ... FROM workspaces w with issues aliased as i.
 */
export const VERIFY_SET_SQL = `verification='pending',
  verify_started_at = $START,
  verify_after = $START + greatest(make_interval(mins => w.observation_minutes),
    CASE WHEN i.occurrences > 1 THEN least(interval '7 days', 3 * (i.last_seen - i.first_seen) / (i.occurrences - 1)) ELSE interval '0' END),
  verification_note = CASE WHEN i.occurrences > 1
    THEN 'Fix deployed. Watching production for recurrences.'
    ELSE 'Fix deployed. Watching production for recurrences. This error was seen only once, so a quiet window is weak evidence.' END`;

export const STATUSES = ["new", "open", "investigating", "fix_in_progress", "resolved", "reopened", "ignored"] as const;
export type IssueStatus = (typeof STATUSES)[number];
export const ACTIVE: IssueStatus[] = ["new", "open", "investigating", "fix_in_progress", "reopened"];

export type Issue = {
  id: string;
  project_id: string;
  project_name?: string;
  fingerprint: string;
  source: string;
  title: string;
  message: string | null;
  culprit: string | null;
  stack: StackFrame[] | null;
  level: string;
  severity: "low" | "medium" | "high" | "critical";
  status: IssueStatus;
  resolution: "verified" | "manual" | null;
  verification: "none" | "pending" | "passed" | "failed";
  verification_note: string | null;
  environment: string | null;
  external_url: string | null;
  first_seen: Date;
  last_seen: Date;
  occurrences: number;
  first_deployment_id: string | null;
  fix_reported_at: Date | null;
  verify_started_at: Date | null;
  verify_after: Date | null;
  resolved_at: Date | null;
  github_issue_url: string | null;
  is_demo: boolean;
};

const SEVERITY_ORDER = `CASE severity WHEN 'critical' THEN 0 WHEN 'high' THEN 1 WHEN 'medium' THEN 2 ELSE 3 END`;

export async function listIssues(ctx: Ctx, f: { projectId?: string; status?: string; q?: string; limit?: number } = {}) {
  const statuses = f.status === "active" || !f.status ? ACTIVE : f.status === "all" ? [...STATUSES] : [f.status];
  return tx(ctx, (sql) =>
    sql.query<Issue>(
      `SELECT i.*, p.name AS project_name FROM issues i JOIN projects p ON p.id = i.project_id
       WHERE ($1::uuid IS NULL OR i.project_id = $1) AND i.status = ANY($2::text[])
         AND ($3::text IS NULL OR i.title ILIKE '%' || $3 || '%' OR i.message ILIKE '%' || $3 || '%')
       ORDER BY ${SEVERITY_ORDER.replaceAll("severity", "i.severity")}, i.last_seen DESC LIMIT $4`,
      [f.projectId ?? null, statuses, f.q?.trim() || null, Math.min(f.limit ?? 100, 500)],
    ),
  );
}

export async function getIssue(ctx: Ctx, id: string, sql?: Sql): Promise<Issue> {
  if (!z.string().uuid().safeParse(id).success) throw notFound("Issue not found");
  const run = (s: Sql) =>
    s.query<Issue>(`SELECT i.*, p.name AS project_name FROM issues i JOIN projects p ON p.id=i.project_id WHERE i.id=$1`, [id]);
  const [row] = sql ? await run(sql) : await tx(ctx, run);
  if (!row) throw notFound("Issue not found");
  return row;
}

export async function issueTimeline(ctx: Ctx, id: string) {
  return tx(ctx, async (sql) => ({
    events: await sql.query<{ id: string; kind: string; source: string; title: string; message: string | null; occurred_at: Date; environment: string | null; payload: Record<string, unknown> }>(
      `SELECT id, kind, source, title, message, occurred_at, environment, payload FROM events WHERE issue_id=$1 ORDER BY occurred_at DESC LIMIT 20`,
      [id],
    ),
    fixes: await sql.query<{ id: string; summary: string; commit_sha: string | null; pr_url: string | null; deployed: boolean; reported_by: string; created_at: Date }>(
      `SELECT * FROM fix_reports WHERE issue_id=$1 ORDER BY created_at DESC`,
      [id],
    ),
    investigations: await sql.query<{ id: string; created_by: string; question: string | null; notes: string | null; created_at: Date }>(
      `SELECT id, created_by, question, notes, created_at FROM investigations WHERE issue_id=$1 ORDER BY created_at DESC`,
      [id],
    ),
  }));
}

/** User-driven transitions. Verified resolution is never set here (ADR-010). */
const TRANSITIONS: Record<string, { from: IssueStatus[]; to: IssueStatus }> = {
  acknowledge: { from: ["new", "reopened"], to: "open" },
  investigate: { from: ["new", "open", "reopened"], to: "investigating" },
  ignore: { from: ["new", "open", "investigating", "reopened", "fix_in_progress"], to: "ignored" },
  unignore: { from: ["ignored"], to: "open" },
  resolve_manual: { from: ["new", "open", "investigating", "fix_in_progress", "reopened"], to: "resolved" },
  reopen: { from: ["resolved"], to: "reopened" },
};
export type IssueAction = keyof typeof TRANSITIONS;

export async function transition(ctx: Ctx, id: string, action: IssueAction) {
  const t = TRANSITIONS[action];
  if (!t) throw new AppError("Unknown action");
  return tx(ctx, async (sql) => {
    const issue = await getIssue(ctx, id, sql);
    if (!t.from.includes(issue.status)) throw new AppError(`Cannot ${action.replace("_", " ")} an issue that is ${issue.status.replaceAll("_", " ")}`, 409, "invalid_transition");
    const manual = action === "resolve_manual";
    await sql.query(
      `UPDATE issues SET status=$2,
         resolution = CASE WHEN $3 THEN 'manual' WHEN $2 <> 'resolved' THEN NULL ELSE resolution END,
         resolved_at = CASE WHEN $3 THEN now() WHEN $2 <> 'resolved' THEN NULL ELSE resolved_at END,
         verification = CASE WHEN $3 AND verification = 'pending' THEN 'none' ELSE verification END
       WHERE id=$1`,
      [id, t.to, manual],
    );
    await audit(sql, ctx.workspaceId, ctx.actor, `issue.${action}`, { type: "issue", id });
    return t.to;
  });
}

export async function createInvestigation(ctx: Ctx, issueId: string, input: { question?: string; notes?: string; createdBy: string }) {
  return tx(ctx, async (sql) => {
    const issue = await getIssue(ctx, issueId, sql);
    const [inv] = await sql.query<{ id: string }>(
      `INSERT INTO investigations(workspace_id, project_id, issue_id, created_by, question, notes) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`,
      [ctx.workspaceId, issue.project_id, issueId, input.createdBy.slice(0, 100), input.question?.slice(0, 2000) ?? null, input.notes?.slice(0, 10000) ?? null],
    );
    if (["new", "open", "reopened"].includes(issue.status)) await sql.query(`UPDATE issues SET status='investigating' WHERE id=$1`, [issueId]);
    await audit(sql, ctx.workspaceId, ctx.actor, "issue.investigation_created", { type: "issue", id: issueId }, { investigationId: inv.id });
    return { investigationId: inv.id, status: ["new", "open", "reopened"].includes(issue.status) ? "investigating" : issue.status };
  });
}

export const FixReport = z.object({
  summary: z.string().trim().min(3).max(4000),
  commit_sha: z.string().trim().regex(/^[0-9a-f]{7,40}$/i, "commit_sha must be a git SHA").optional().nullable(),
  pr_url: z.string().trim().url().max(500).optional().nullable(),
  deployed: z.boolean().default(false),
});

/**
 * A fix was made. Status → fix_in_progress. Verification begins when the fix is live:
 * immediately if `deployed`, otherwise at the next ready production deployment.
 */
export async function reportFix(ctx: Ctx, issueId: string, input: z.input<typeof FixReport>, reportedBy: string) {
  const f = FixReport.parse(input);
  return tx(ctx, async (sql) => {
    const issue = await getIssue(ctx, issueId, sql);
    if (issue.status === "ignored") throw new AppError("Un-ignore the issue before reporting a fix", 409, "invalid_transition");
    await sql.query(
      `INSERT INTO fix_reports(workspace_id, issue_id, summary, commit_sha, pr_url, deployed, reported_by) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [ctx.workspaceId, issueId, f.summary, f.commit_sha ?? null, f.pr_url ?? null, f.deployed, reportedBy.slice(0, 100)],
    );
    await sql.query(
      `UPDATE issues SET status='fix_in_progress', fix_reported_at=now(), verification='none', resolution=NULL, resolved_at=NULL,
         verification_note='Fix reported. Waiting for it to be deployed to production.' WHERE id=$1`,
      [issueId],
    );
    await audit(sql, ctx.workspaceId, ctx.actor, "issue.fix_reported", { type: "issue", id: issueId }, { commit_sha: f.commit_sha ?? null, deployed: f.deployed });
    if (f.deployed) return startVerification(ctx, sql, issueId);
    return { status: "fix_in_progress" as const, verification: "none" as const, plan: "Verification starts automatically when the next production deployment is ready (Vercel), or when someone marks the fix as deployed." };
  });
}

/** Begin the observation window now (fix confirmed live). */
export async function markFixDeployed(ctx: Ctx, issueId: string) {
  return tx(ctx, async (sql) => {
    const issue = await getIssue(ctx, issueId, sql);
    if (issue.status !== "fix_in_progress") throw new AppError("Report a fix before marking it deployed", 409, "invalid_transition");
    await audit(sql, ctx.workspaceId, ctx.actor, "issue.fix_deployed", { type: "issue", id: issueId });
    return startVerification(ctx, sql, issueId);
  });
}

async function startVerification(ctx: Ctx, sql: Sql, issueId: string) {
  const [row] = await sql.query<{ verify_after: Date }>(
    `UPDATE issues i SET ${VERIFY_SET_SQL.replaceAll("$START", "now()")}
     FROM workspaces w WHERE w.id = i.workspace_id AND i.id=$1 RETURNING i.verify_after`,
    [issueId],
  );
  await enqueue(sql, { kind: "verify_issue", workspaceId: ctx.workspaceId, payload: { issueId }, runAt: new Date(row.verify_after), dedupeKey: `verify:${issueId}` });
  return { status: "fix_in_progress" as const, verification: "pending" as const, verify_after: new Date(row.verify_after).toISOString(), plan: "Uptime will mark the issue verified if no new occurrences arrive and uptime checks pass during the observation window." };
}

/**
 * Worker: decide verification from evidence. Never called from user input.
 * Signals: (1) no occurrences since the fix went live, (2) all enabled checks' latest result ok.
 */
export async function verifyIssue(workspaceId: string, issueId: string, now = new Date()) {
  return withWorkspace(workspaceId, async (sql) => {
    const [issue] = await sql.query<Issue>(`SELECT * FROM issues WHERE id=$1`, [issueId]);
    if (!issue || issue.verification !== "pending" || !issue.verify_started_at) return { outcome: "skipped" as const };
    if (issue.verify_after && new Date(issue.verify_after) > now) return { outcome: "not_due" as const, at: new Date(issue.verify_after) };

    const [{ n }] = await sql.query<{ n: number }>(`SELECT count(*)::int AS n FROM events WHERE issue_id=$1 AND kind='error' AND occurred_at >= $2`, [issueId, issue.verify_started_at]);
    const checks = await sql.query<{ url: string; ok: boolean | null }>(
      `SELECT c.url, (SELECT r.ok FROM check_results r WHERE r.check_id=c.id ORDER BY r.created_at DESC LIMIT 1) AS ok
       FROM checks c WHERE c.project_id=$1 AND c.enabled`,
      [issue.project_id],
    );
    const failing = checks.filter((c) => c.ok === false);
    const signals = [`no new occurrences since ${new Date(issue.verify_started_at).toISOString()}`];
    if (checks.length) signals.push(`${checks.length - failing.length}/${checks.length} uptime checks passing`);
    else signals.push("no uptime checks configured (verification used the error signal only)");

    if (n === 0 && failing.length === 0) {
      await sql.query(
        `UPDATE issues SET status='resolved', resolution='verified', verification='passed', resolved_at=now(), verification_note=$2 WHERE id=$1`,
        [issueId, `Verified: ${signals.join("; ")}.`],
      );
      await audit(sql, workspaceId, { type: "system", id: null }, "issue.verified", { type: "issue", id: issueId }, { signals });
      return { outcome: "passed" as const, signals };
    }
    const reason = n > 0 ? `${n} new occurrence(s) after the fix went live` : `uptime check failing: ${failing.map((c) => c.url).join(", ")}`;
    await sql.query(
      `UPDATE issues SET verification='failed', status = CASE WHEN $3 THEN 'reopened' ELSE status END, verification_note=$2 WHERE id=$1`,
      [issueId, `Verification failed: ${reason}.`, n > 0],
    );
    await audit(sql, workspaceId, { type: "system", id: null }, "issue.verification_failed", { type: "issue", id: issueId }, { reason });
    return { outcome: "failed" as const, reason };
  });
}

export async function setGithubIssueUrl(sql: Sql, issueId: string, url: string) {
  await sql.query(`UPDATE issues SET github_issue_url=$2 WHERE id=$1`, [issueId, url]);
}
