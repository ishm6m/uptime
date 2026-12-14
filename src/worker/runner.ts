import { asSystem, withWorkspace } from "@/lib/db";
import { diagnoseIssue, recordFailedDiagnosis } from "@/lib/ai/diagnose";
import { runCheck, scheduleDueChecks } from "@/lib/checks";
import { integrationSecrets, runVercelSync } from "@/lib/integrations";
import { ProviderError, type Fetch } from "@/lib/integrations/http";
import { fetchLatestSentryEvent } from "@/lib/integrations/sentry";
import { cleanText } from "@/lib/ingest";
import { claim, complete, enqueue, extendLock, fail, reapExpired, RetryLater, type Job, type JobKind } from "@/lib/jobs";
import { markInconclusive, verifyIssue } from "@/lib/verify";

type Deps = { fetch: Fetch; log: (msg: string, extra?: Record<string, unknown>) => void };
const defaultDeps: Deps = {
  fetch,
  log: (msg, extra) => console.log(JSON.stringify({ t: new Date().toISOString(), component: "worker", msg, ...extra })),
};

/** Push a job back without spending an attempt (waiting on another job, not failing). */
async function defer(job: Job, at: Date) {
  await asSystem((sql) => sql.query(`UPDATE jobs SET status='queued', attempts = attempts - 1, run_at=$2, locked_until=NULL WHERE id=$1`, [job.id, at]));
}

async function handle(job: Job, deps: Deps): Promise<"done" | "deferred"> {
  const ws = job.workspace_id!;
  const p = job.payload as Record<string, string>;
  switch (job.kind) {
    case "diagnose_issue": {
      // let a pending Sentry stack-trace fetch land first so the diagnosis sees the stack
      const pending = await asSystem((sql) => sql.query(`SELECT 1 FROM jobs WHERE dedupe_key=$1 AND status IN ('queued','running')`, [`sentry-event:${p.issueId}`]));
      if (pending.length) {
        await defer(job, new Date(Date.now() + 10_000));
        return "deferred";
      }
      const r = await diagnoseIssue(ws, p.issueId, p.trigger ?? "auto_new", deps.fetch);
      deps.log("diagnosis", { issueId: p.issueId, status: r.status });
      return "done";
    }
    case "run_check":
      await runCheck(ws, p.checkId, deps.fetch);
      return "done";
    case "verify_issue": {
      const r = await verifyIssue(ws, p.issueId, new Date(), deps.fetch);
      if (r.outcome === "not_due") {
        await defer(job, r.at);
        return "deferred";
      }
      deps.log("verification", { issueId: p.issueId, outcome: r.outcome });
      return "done";
    }
    case "sync_vercel":
      deps.log("vercel sync", { integrationId: p.integrationId, new: await runVercelSync(ws, p.integrationId, deps.fetch) });
      return "done";
    case "fetch_sentry_event": {
      const [issue] = await asSystem((sql) =>
        sql.query<{ project_id: string; fingerprint: string }>(`SELECT project_id, fingerprint FROM issues WHERE id=$1 AND workspace_id=$2`, [p.issueId, ws]),
      );
      if (!issue?.fingerprint.startsWith("sentry:")) return "done";
      const s = await integrationSecrets(ws, issue.project_id, "sentry");
      if (!s?.secrets.auth_token || !s.config.org_slug) return "done";
      const ev = cleanText(await fetchLatestSentryEvent(deps.fetch, { baseUrl: s.config.base_url, org: s.config.org_slug, token: s.secrets.auth_token }, issue.fingerprint.slice(7)));
      await asSystem((sql) =>
        sql.query(`UPDATE issues SET stack = coalesce($2::jsonb, stack), message = coalesce(message, $3) WHERE id=$1`, [p.issueId, ev.stack ? JSON.stringify(ev.stack.slice(-60)) : null, ev.message]),
      );
      return "done";
    }
    case "prune_events": {
      const days = Number(process.env.UPTIME_EVENT_RETENTION_DAYS ?? 30);
      await asSystem(async (sql) => {
        await sql.query(`DELETE FROM events WHERE received_at < now() - make_interval(days => $1)`, [days]);
        await sql.query(`DELETE FROM check_results WHERE created_at < now() - make_interval(days => $1)`, [days]);
        await sql.query(`DELETE FROM jobs WHERE status='done' AND finished_at < now() - interval '7 days'`);
        await sql.query(`DELETE FROM sessions WHERE expires_at < now()`);
        await sql.query(`DELETE FROM rate_limits WHERE window_start < now() - interval '1 day'`);
      });
      return "done";
    }
  }
}

/** A job that will not be tried again must not leave the issue waiting for it. */
async function gaveUp(job: Job, error: string) {
  const { issueId, trigger } = job.payload as Record<string, string>;
  if (job.kind === "diagnose_issue") await recordFailedDiagnosis(job.workspace_id!, issueId, trigger ?? "auto_new", `Gave up after ${job.attempts} attempts. ${error}`);
  if (job.kind === "verify_issue") await withWorkspace(job.workspace_id!, (sql) => markInconclusive(sql, job.workspace_id!, issueId, "Uptime could not finish the verification because of repeated errors. Details are in the worker log."));
}

/** Claim and run one job. Returns false when the queue is empty. */
export async function runOne(deps: Partial<Deps> = {}, kinds?: JobKind[]): Promise<boolean> {
  const d = { ...defaultDeps, ...deps };
  const job = await claim(kinds);
  if (!job) return false;
  const beat = setInterval(() => void extendLock(job.id).catch(() => {}), 60_000);
  try {
    if ((await handle(job, d)) === "done") await complete(job.id);
  } catch (e) {
    const error = e instanceof Error ? e.message : String(e);
    const retryAt = e instanceof RetryLater ? e.at : e instanceof ProviderError ? e.retryAfter : undefined;
    const dead = await fail(job, e, retryAt);
    d.log(dead ? "job dead-lettered" : "job failed, will retry", { jobId: job.id, kind: job.kind, error });
    if (dead) await gaveUp(job, error);
  } finally {
    clearInterval(beat);
  }
  return true;
}

/** Drain everything currently due (tests, "run now"). */
export async function drain(deps: Partial<Deps> = {}, max = 100) {
  let n = 0;
  while (n < max && (await runOne(deps))) n++;
  return n;
}

let lastPrune = 0;

/**
 * Jobs run in separate lanes, so a model that takes minutes never delays an uptime check.
 * Several check lanes keep one site that times out from holding up the others.
 */
const CHECKS: JobKind[] = ["run_check"];
const REST: JobKind[] = ["verify_issue", "prune_events"];
const SLOW: JobKind[] = ["diagnose_issue", "fetch_sentry_event", "sync_vercel"];
const LANES = [CHECKS, CHECKS, CHECKS, REST, SLOW];

/** Long-running loop: schedule checks and run every lane until aborted. */
export async function loop(signal: AbortSignal, deps: Partial<Deps> = {}, onAlive: () => Promise<void> = async () => {}) {
  const d = { ...defaultDeps, ...deps };
  const idleMs = Number(process.env.UPTIME_WORKER_POLL_MS ?? 2000);
  const repeat = async (step: () => Promise<boolean>) => {
    while (!signal.aborted) {
      try {
        if (!(await step())) await new Promise((r) => setTimeout(r, idleMs));
      } catch (e) {
        d.log("worker loop error", { error: e instanceof Error ? e.message : String(e) });
        await new Promise((r) => setTimeout(r, idleMs * 5));
      }
    }
  };
  d.log("worker started");
  await Promise.all([
    repeat(async () => {
      await scheduleDueChecks(); // also proves the database is reachable
      for (const job of await reapExpired()) await gaveUp(job, "The worker stopped during the last attempt.");
      await onAlive();
      if (Date.now() - lastPrune > 24 * 3600e3) {
        lastPrune = Date.now();
        await asSystem((sql) => enqueue(sql, { kind: "prune_events", workspaceId: null, payload: {}, dedupeKey: "prune" }));
      }
      return false;
    }),
    ...LANES.map((kinds) => repeat(() => runOne(d, kinds))),
  ]);
  d.log("worker stopped");
}
