import { audit } from "./audit";
import { withWorkspace, type Sql } from "./db";
import { queueDiagnosis } from "./ingest";
import { integrationSecrets } from "./integrations";
import { ProviderError, type Fetch } from "./integrations/http";
import { fetchSentryLastSeen } from "./integrations/sentry";
import type { Issue } from "./issues";

/** How long past the window to wait for missing evidence before giving up as "inconclusive". */
const GRACE_MS = 24 * 3600e3;

type Evidence =
  | { is: "quiet"; signal: string } // a source that would have told us saw no new error
  | { is: "back"; at: Date | null }
  | { is: "wait"; why: string; retryMs: number } // evidence can still arrive
  | { is: "unknown"; why: string }; // it cannot

const asSentry = (i: Issue) => i.source === "sentry" && i.fingerprint.startsWith("sentry:");

/** Ask Sentry when it last saw this error. null = no token, so only webhooks can tell. Runs outside any transaction. */
async function askSentry(workspaceId: string, i: Issue, fetchImpl: Fetch): Promise<Evidence | null> {
  const s = await integrationSecrets(workspaceId, i.project_id, "sentry");
  if (!s) return { is: "unknown", why: "Sentry is no longer connected to this project, so Uptime cannot see whether the error came back." };
  if (!s.secrets.auth_token || !s.config.org_slug) return null;
  try {
    const seen = await fetchSentryLastSeen(fetchImpl, { baseUrl: s.config.base_url, org: s.config.org_slug, token: s.secrets.auth_token }, i.fingerprint.slice(7));
    if (!seen) return { is: "unknown", why: "Sentry did not say when it last saw this error." };
    return seen >= new Date(i.verify_started_at!) ? { is: "back", at: seen } : { is: "quiet", signal: `Sentry last saw this error at ${seen.toISOString()}, before the window started` };
  } catch (e) {
    const why = `Uptime could not ask Sentry whether the error came back (${e instanceof ProviderError && e.status ? `HTTP ${e.status}` : "Sentry not reachable"}).`;
    return e instanceof ProviderError && e.retryable ? { is: "wait", why, retryMs: 5 * 60e3 } : { is: "unknown", why: `${why} Check the auth token and organization in the Sentry integration.` };
  }
}

/** Can silence be trusted for this issue? Depends on where its errors come from. */
async function errorEvidence(sql: Sql, i: Issue): Promise<Evidence> {
  if (i.is_demo) return { is: "quiet", signal: "no new sample errors" };
  if (i.source === "check") {
    const [c] = await sql.query<{ enabled: boolean; interval_seconds: number; passed: number }>(
      // the result that started the window does not count as evidence from inside it
      `SELECT enabled, interval_seconds, (SELECT count(*)::int FROM check_results r WHERE r.check_id=c.id AND r.ok AND r.created_at > $2::timestamptz + interval '1 second') AS passed
       FROM checks c WHERE c.id::text=$1`,
      [i.fingerprint.slice("check:".length), i.verify_started_at],
    );
    if (!c?.enabled) return { is: "unknown", why: "The uptime check that found this problem is paused or deleted, so nothing tested the fix." };
    if (!c.passed) return { is: "wait", why: "The uptime check has not run again yet.", retryMs: c.interval_seconds * 1000 };
    return { is: "quiet", signal: `the check passed ${c.passed} time${c.passed === 1 ? "" : "s"} since then` };
  }
  if (asSentry(i)) {
    const [{ n }] = await sql.query<{ n: number }>(`SELECT count(*)::int AS n FROM events WHERE issue_id=$1 AND external_id LIKE 'event:%' AND payload->>'via' = 'error'`, [i.id]);
    if (n) return { is: "quiet", signal: "Sentry sends every occurrence of this error to Uptime, and sent none" };
    return {
      is: "unknown",
      why: "No new error arrived, but Sentry only told Uptime that this issue exists and may not report repeats. Add a Sentry auth token and organization slug to the integration, so that Uptime can check when the error was last seen.",
    };
  }
  return { is: "unknown", why: `Uptime has no way to confirm that errors from "${i.source}" stopped.` };
}

/**
 * Worker: decide verification from evidence. Never called from user input.
 *   passed        the error's own source confirms that it did not come back, and no uptime check is failing
 *   failed        the error came back
 *   inconclusive  the evidence is missing. The issue stays open; "nothing arrived" alone is never a pass.
 */
export async function verifyIssue(workspaceId: string, issueId: string, now = new Date(), fetchImpl: Fetch = fetch) {
  const open = (i: Issue | undefined) => {
    if (!i || i.verification !== "pending" || !i.verify_started_at) return { outcome: "skipped" as const };
    if (i.verify_after && new Date(i.verify_after) > now) return { outcome: "not_due" as const, at: new Date(i.verify_after) };
    return null;
  };
  const [before] = await withWorkspace(workspaceId, (sql) => sql.query<Issue>(`SELECT * FROM issues WHERE id=$1`, [issueId]));
  const early = open(before);
  if (early) return early;
  const fromSentry = !before.is_demo && asSentry(before) ? await askSentry(workspaceId, before, fetchImpl) : null;

  return withWorkspace(workspaceId, async (sql) => {
    // things may have changed while Sentry answered
    const [issue] = await sql.query<Issue>(`SELECT * FROM issues WHERE id=$1 FOR UPDATE`, [issueId]);
    const changed = open(issue);
    if (changed) return changed;
    const started = new Date(issue.verify_started_at!);
    const system = { type: "system" as const, id: null };

    const [{ n, unresolved }] = await sql.query<{ n: number; unresolved: number }>(
      `SELECT count(*) FILTER (WHERE kind='error')::int AS n, count(*) FILTER (WHERE kind='issue_state' AND payload->>'action'='unresolved')::int AS unresolved
       FROM events WHERE issue_id=$1 AND occurred_at >= $2`,
      [issueId, started],
    );
    const ev: Evidence = n > 0 ? { is: "back", at: null } : (fromSentry ?? (await errorEvidence(sql, issue)));
    if (ev.is === "back") {
      const reason = ev.at ? `Sentry saw the error again at ${ev.at.toISOString()}, after the fix went live` : `${n} new occurrence(s) after the fix went live`;
      await sql.query(`UPDATE issues SET verification='failed', status='reopened', verify_after=NULL, verification_note=$2, last_seen=greatest(last_seen, $3::timestamptz) WHERE id=$1`, [issueId, `Verification failed: ${reason}.`, ev.at]);
      await audit(sql, workspaceId, system, "issue.verification_failed", { type: "issue", id: issueId }, { reason });
      await queueDiagnosis(sql, workspaceId, issueId, "auto_regression");
      return { outcome: "failed" as const, reason };
    }

    const checks = await sql.query<{ url: string; interval_seconds: number; ok: boolean | null; fresh: boolean | null }>(
      `SELECT c.url, c.interval_seconds, r.ok, r.created_at >= $2 AS fresh FROM checks c
       LEFT JOIN LATERAL (SELECT ok, created_at FROM check_results WHERE check_id=c.id ORDER BY created_at DESC LIMIT 1) r ON true
       WHERE c.project_id=$1 AND c.enabled`,
      [issue.project_id, started],
    );
    const failing = checks.filter((c) => c.ok === false);

    let wait: { why: string; retryMs: number } | null = ev.is === "wait" ? ev : null;
    // one failed check at this moment proves nothing about the fix: look again after it has run again
    if (!wait && failing.length && ev.is === "quiet")
      wait = { why: `The error did not come back, but an uptime check is failing: ${failing.map((c) => c.url).join(", ")}.`, retryMs: Math.max(...failing.map((c) => c.interval_seconds)) * 1000 };
    if (wait && now.getTime() < new Date(issue.verify_after!).getTime() + GRACE_MS) {
      await sql.query(`UPDATE issues SET verification_note=$2 WHERE id=$1`, [issueId, `${wait.why} Not verified yet; Uptime will look again.`]);
      return { outcome: "not_due" as const, at: new Date(now.getTime() + wait.retryMs + 10_000) };
    }

    const why = wait?.why ?? (ev.is === "unknown" ? ev.why : unresolved ? "Sentry marked this issue as unresolved again during the observation window." : null);
    if (why || ev.is !== "quiet") {
      await markInconclusive(sql, workspaceId, issueId, why ?? "Not enough evidence.");
      return { outcome: "inconclusive" as const, reason: why };
    }

    const signals = [`no new occurrences since ${started.toISOString()}`, ev.signal];
    const passing = checks.filter((c) => c.ok && c.fresh).length;
    signals.push(checks.length ? `${passing}/${checks.length} uptime checks passing` : "no uptime checks configured (verification used the error signal only)");
    if (issue.occurrences === 1) signals.push("this error was seen only once, so the evidence is weak");
    await sql.query(
      `UPDATE issues SET status='resolved', resolution='verified', verification='passed', resolved_at=now(), verify_after=NULL, verification_note=$2 WHERE id=$1`,
      [issueId, `Verified: ${signals.join("; ")}.`],
    );
    await audit(sql, workspaceId, system, "issue.verified", { type: "issue", id: issueId }, { signals });
    return { outcome: "passed" as const, signals };
  });
}

export async function markInconclusive(sql: Sql, workspaceId: string, issueId: string, why: string) {
  const rows = await sql.query(`UPDATE issues SET verification='inconclusive', verify_after=NULL, verification_note=$2 WHERE id=$1 AND verification='pending' RETURNING id`, [issueId, `Could not verify. ${why}`]);
  if (rows.length) await audit(sql, workspaceId, { type: "system", id: null }, "issue.verification_inconclusive", { type: "issue", id: issueId }, { reason: why });
}
