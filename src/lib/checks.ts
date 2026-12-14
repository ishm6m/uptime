import { z } from "zod";
import { asSystem, withWorkspace } from "./db";
import { audit } from "./audit";
import { ingest } from "./ingest";
import { VERIFY_SET_SQL } from "./issues";
import { readText } from "./integrations/http";
import { enqueue } from "./jobs";
import { requireRole, tx, type Ctx } from "./workspaces";
import { assertPublicUrl } from "./net";

export { isPrivateAddress } from "./net";

export const CheckInput = z.object({
  url: z.string().trim().url().refine((u) => /^https?:\/\//i.test(u), "Only http(s) URLs can be checked"),
  interval_seconds: z.coerce.number().int().min(60, "Minimum interval is 60 seconds").max(3600).default(300),
  expected_status: z.coerce.number().int().min(100).max(599).default(200),
  timeout_ms: z.coerce.number().int().min(1000).max(30000).default(10000),
  expected_text: z.string().max(200).optional().nullable().transform((v) => v?.trim() || null),
});

export type Check = z.infer<typeof CheckInput> & { id: string; project_id: string; enabled: boolean; last_ok: boolean | null; consecutive_failures: number; next_run_at: Date };

export async function createCheck(ctx: Ctx, projectId: string, input: z.input<typeof CheckInput>) {
  requireRole(ctx, "admin");
  const c = CheckInput.parse(input);
  return tx(ctx, async (sql) => {
    const [row] = await sql.query<{ id: string }>(
      `INSERT INTO checks(workspace_id, project_id, url, interval_seconds, expected_status, timeout_ms, expected_text)
       VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [ctx.workspaceId, projectId, c.url, c.interval_seconds, c.expected_status, c.timeout_ms, c.expected_text],
    );
    await audit(sql, ctx.workspaceId, ctx.actor, "check.create", { type: "check", id: row.id }, { url: c.url });
    return row;
  });
}

export async function deleteCheck(ctx: Ctx, id: string) {
  requireRole(ctx, "admin");
  await tx(ctx, async (sql) => {
    await sql.query(`DELETE FROM checks WHERE id=$1`, [id]);
    await audit(sql, ctx.workspaceId, ctx.actor, "check.delete", { type: "check", id });
  });
}

export async function setCheckEnabled(ctx: Ctx, id: string, enabled: boolean) {
  requireRole(ctx, "admin");
  await tx(ctx, (sql) => sql.query(`UPDATE checks SET enabled=$2, next_run_at=now() WHERE id=$1`, [id, enabled]));
}

export async function listChecks(ctx: Ctx, projectId: string) {
  return tx(ctx, async (sql) => {
    const checks = await sql.query<Check>(`SELECT * FROM checks WHERE project_id=$1 ORDER BY created_at`, [projectId]);
    const results = await sql.query<{ check_id: string; ok: boolean; status_code: number | null; latency_ms: number | null; error: string | null; created_at: Date }>(
      `SELECT * FROM (SELECT r.*, row_number() OVER (PARTITION BY r.check_id ORDER BY r.created_at DESC) rn
         FROM check_results r JOIN checks c ON c.id = r.check_id WHERE c.project_id=$1) x WHERE rn <= 30 ORDER BY created_at DESC`,
      [projectId],
    );
    return checks.map((c) => ({ ...c, results: results.filter((r) => r.check_id === c.id) }));
  });
}

/** "Run now" from the UI: queue immediately. */
export async function runCheckNow(ctx: Ctx, id: string) {
  await tx(ctx, (sql) => enqueue(sql, { kind: "run_check", workspaceId: ctx.workspaceId, payload: { checkId: id }, dedupeKey: `check:${id}` }));
}

export type CheckOutcome = { ok: boolean; statusCode: number | null; latencyMs: number; error: string | null };

/** One HTTP probe: manual redirects (max 5), each hop SSRF-checked, body read up to 256 KB. */
export async function probe(c: { url: string; expected_status: number; timeout_ms: number; expected_text: string | null }, fetchImpl: typeof fetch = fetch): Promise<CheckOutcome> {
  const start = Date.now();
  const signal = AbortSignal.timeout(c.timeout_ms);
  try {
    let url = new URL(c.url);
    let res: Response | undefined;
    for (let hop = 0; hop <= 5; hop++) {
      if (process.env.UPTIME_ALLOW_PRIVATE_CHECKS !== "true") await assertPublicUrl(url, "the server operator can allow it with UPTIME_ALLOW_PRIVATE_CHECKS=true");
      res = await fetchImpl(url, { redirect: "manual", signal, headers: { "user-agent": `UptimeMonitor/1.0 (+${process.env.UPTIME_PUBLIC_URL ?? "self-hosted"})` } });
      const loc = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && loc) {
        url = new URL(loc, url);
        continue;
      }
      break;
    }
    const latencyMs = Date.now() - start;
    if (!res) throw new Error("No response");
    if (res.status !== c.expected_status) return { ok: false, statusCode: res.status, latencyMs, error: `Expected HTTP ${c.expected_status}, got ${res.status}` };
    if (c.expected_text) {
      const { text } = await readText(res.body, 256 * 1024);
      if (!text.includes(c.expected_text)) return { ok: false, statusCode: res.status, latencyMs, error: `Response did not contain "${c.expected_text}"` };
    }
    return { ok: true, statusCode: res.status, latencyMs, error: null };
  } catch (e) {
    const msg = e instanceof Error ? (e.name === "TimeoutError" ? `Timed out after ${c.timeout_ms} ms` : e.message) : String(e);
    return { ok: false, statusCode: null, latencyMs: Date.now() - start, error: msg };
  }
}

const FAILURES_BEFORE_ISSUE = 2;

/** Worker job: run a check, store the result, raise/recover the check's issue. */
export async function runCheck(workspaceId: string, checkId: string, fetchImpl: typeof fetch = fetch) {
  const [c] = await withWorkspace(workspaceId, (sql) => sql.query<Check & { workspace_id: string }>(`SELECT * FROM checks WHERE id=$1`, [checkId]));
  if (!c || !c.enabled) return null;
  const r = await probe(c, fetchImpl);
  const failures = r.ok ? 0 : c.consecutive_failures + 1;
  const [res] = await withWorkspace(workspaceId, async (sql) => {
    await sql.query(`UPDATE checks SET last_ok=$2, consecutive_failures=$3, next_run_at = now() + make_interval(secs => interval_seconds) WHERE id=$1`, [checkId, r.ok, failures]);
    return sql.query<{ id: string; created_at: Date }>(
      `INSERT INTO check_results(workspace_id, check_id, ok, status_code, latency_ms, error) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id, created_at`,
      [workspaceId, checkId, r.ok, r.statusCode, r.latencyMs, r.error],
    );
  });
  const target = { workspaceId, projectId: c.project_id };
  const fingerprint = `check:${checkId}`;
  if (!r.ok && failures >= FAILURES_BEFORE_ISSUE) {
    await ingest(target, [{
      source: "check", kind: "error", externalId: `check:${res.id}`, fingerprint,
      title: `Uptime check failing: ${c.url}`, message: r.error, level: "error",
      severity: r.statusCode === null || r.statusCode >= 500 ? "critical" : "high",
      environment: "production", occurredAt: new Date(res.created_at), culprit: c.url,
      payload: { statusCode: r.statusCode, latencyMs: r.latencyMs, consecutiveFailures: failures },
    }]);
  } else if (r.ok && c.consecutive_failures >= FAILURES_BEFORE_ISSUE) {
    await ingest(target, [{
      source: "check", kind: "check", externalId: `check:${res.id}`, fingerprint,
      title: `Uptime check recovered: ${c.url}`, message: `HTTP ${r.statusCode} in ${r.latencyMs} ms`,
      environment: "production", occurredAt: new Date(res.created_at), payload: { statusCode: r.statusCode, latencyMs: r.latencyMs },
    }]);
    // outage over: no longer critical, and recovery starts the same evidence-based verification window
    await withWorkspace(workspaceId, async (sql) => {
      const rows = await sql.query<{ id: string; verify_after: Date }>(
        `UPDATE issues i SET severity = CASE WHEN i.severity='critical' THEN 'high' ELSE i.severity END,
           ${VERIFY_SET_SQL.replaceAll("$START", "$3::timestamptz")}
         FROM workspaces w WHERE w.id=i.workspace_id AND i.project_id=$1 AND i.fingerprint=$2
           AND i.status NOT IN ('resolved','ignored') AND i.verification <> 'pending'
         RETURNING i.id, i.verify_after`,
        [c.project_id, fingerprint, new Date(res.created_at)],
      );
      for (const i of rows) {
        await sql.query(`UPDATE issues SET verification_note='Check recovered. Watching for repeat failures before marking it verified.' WHERE id=$1`, [i.id]);
        await enqueue(sql, { kind: "verify_issue", workspaceId, payload: { issueId: i.id }, runAt: new Date(i.verify_after), dedupeKey: `verify:${i.id}` });
      }
    });
  }
  return r;
}

/** Scheduler tick: queue due checks and push next_run_at so a check is never double-queued. */
export async function scheduleDueChecks() {
  return asSystem((sql) =>
    sql.transaction(async (t) => {
      const due = await t.query<{ id: string; workspace_id: string }>(
        `UPDATE checks SET next_run_at = now() + make_interval(secs => interval_seconds)
         WHERE id IN (SELECT id FROM checks WHERE enabled AND next_run_at <= now() FOR UPDATE SKIP LOCKED LIMIT 100)
         RETURNING id, workspace_id`,
      );
      for (const d of due) await enqueue(t, { kind: "run_check", workspaceId: d.workspace_id, payload: { checkId: d.id }, dedupeKey: `check:${d.id}`, maxAttempts: 1 });
      return due.length;
    }),
  );
}
