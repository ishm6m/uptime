import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createCheck, isPrivateAddress, probe, runCheck, scheduleDueChecks } from "@/lib/checks";
import { asSystem } from "@/lib/db";
import { getIssue } from "@/lib/issues";
import { claim, enqueue, fail, reapExpired } from "@/lib/jobs";
import { listProjects } from "@/lib/projects";
import { verifyIssue } from "@/lib/verify";
import { addProvider } from "@/lib/ai/settings";
import { latestDiagnoses } from "@/lib/ai/diagnose";
import { ingest } from "@/lib/ingest";
import { loop, runOne } from "@/worker/runner";
import { fakeServer, freshDb, setup } from "./helpers";

let site: Awaited<ReturnType<typeof fakeServer>>;
let up = true;
beforeAll(async () => {
  await freshDb();
  site = await fakeServer((req, _b, res) => {
    if (req.url === "/redirect") { res.statusCode = 302; res.setHeader("location", "/health"); return res.end(); }
    res.statusCode = up ? 200 : 503;
    res.end(up ? "status: ok" : "down");
  });
});
afterAll(() => site.close());

describe("HTTP checks", () => {
  it("blocks private addresses unless explicitly allowed (SSRF)", async () => {
    expect(["127.0.0.1", "10.1.2.3", "192.168.0.1", "169.254.169.254", "::1", "fd00::1", "fe90::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "::ffff:a9fe:a9fe", "64:ff9b::7f00:1"].every(isPrivateAddress)).toBe(true);
    expect(["8.8.8.8", "172.32.0.1", "2606:4700::1111", "::ffff:8.8.8.8"].some(isPrivateAddress)).toBe(false);
    expect((await probe({ url: "http://[::ffff:127.0.0.1]/", expected_status: 200, timeout_ms: 2000, expected_text: null })).error).toMatch(/private address/);
    const r = await probe({ url: `${site.url}/health`, expected_status: 200, timeout_ms: 2000, expected_text: null });
    expect(r).toMatchObject({ ok: false });
    expect(r.error).toMatch(/private address/);
  });

  it("checks status, body text and follows redirects", async () => {
    process.env.UPTIME_ALLOW_PRIVATE_CHECKS = "true";
    expect(await probe({ url: `${site.url}/redirect`, expected_status: 200, timeout_ms: 2000, expected_text: "status: ok" })).toMatchObject({ ok: true, statusCode: 200 });
    expect((await probe({ url: `${site.url}/`, expected_status: 200, timeout_ms: 2000, expected_text: "missing" })).error).toMatch(/did not contain/);
  });

  it("compares an expected redirect with the first answer instead of following it", async () => {
    const at = (expected_status: number) => probe({ url: `${site.url}/redirect`, expected_status, timeout_ms: 2000, expected_text: null });
    expect(await at(302)).toMatchObject({ ok: true, statusCode: 302 });
    expect(await at(301)).toMatchObject({ ok: false, statusCode: 302 });
    expect(await at(200)).toMatchObject({ ok: true, statusCode: 200 });
  });

  it("raises a critical issue after 2 consecutive failures and records recovery", async () => {
    const s = await setup("Checks");
    const { id } = await createCheck(s.ctx, s.projectId, { url: `${site.url}/health`, interval_seconds: 60 });
    expect((await listProjects(s.ctx))[0].health).toBe("unknown");
    await runCheck(s.ws.id, id);
    expect((await listProjects(s.ctx))[0].health).toBe("healthy");
    up = false;
    await runCheck(s.ws.id, id);
    let [issue] = await asSystem((sql) => sql.query<{ id: string }>(`SELECT id FROM issues WHERE workspace_id=$1`, [s.ws.id]));
    expect(issue).toBeUndefined(); // one failure is not an incident
    await runCheck(s.ws.id, id);
    [issue] = await asSystem((sql) => sql.query<{ id: string }>(`SELECT id FROM issues WHERE workspace_id=$1`, [s.ws.id]));
    expect(await getIssue(s.ctx, issue.id)).toMatchObject({ severity: "critical", source: "check" });
    expect((await listProjects(s.ctx))[0].health).toBe("critical");
    up = true;
    await runCheck(s.ws.id, id);
    const [{ n }] = await asSystem((sql) => sql.query<{ n: number }>(`SELECT count(*)::int n FROM events WHERE issue_id=$1 AND kind='check'`, [issue.id]));
    expect(n).toBe(1);
    expect((await listProjects(s.ctx))[0].health).toBe("degraded"); // still open: recovery starts verification
    expect(await getIssue(s.ctx, issue.id)).toMatchObject({ severity: "high", verification: "pending" });
    const later = () => new Date(Date.now() + 31 * 60e3);
    // the recovery itself started the window, so it is no evidence from inside it
    expect((await verifyIssue(s.ws.id, issue.id, later())).outcome).toBe("not_due");
    await runCheck(s.ws.id, id);
    await asSystem((sql) => sql.query(`UPDATE issues SET verify_started_at = verify_started_at - interval '1 minute', verify_after = now() WHERE id=$1`, [issue.id]));
    await asSystem((sql) => sql.query(`DELETE FROM events WHERE issue_id=$1`, [issue.id])); // the outage, now inside the moved window
    expect((await verifyIssue(s.ws.id, issue.id, later())).outcome).toBe("passed");
    expect((await listProjects(s.ctx))[0].health).toBe("healthy");
  });

  it("scheduler queues due checks once", async () => {
    await asSystem((sql) => sql.query(`UPDATE checks SET next_run_at = now() - interval '1 minute'`));
    expect(await scheduleDueChecks()).toBeGreaterThan(0);
    expect(await scheduleDueChecks()).toBe(0);
  });
});

describe("job queue", () => {
  it("dedupes pending jobs, backs off, and dead-letters after max attempts", async () => {
    await asSystem((sql) => sql.query(`DELETE FROM jobs`));
    await asSystem(async (sql) => {
      await enqueue(sql, { kind: "prune_events", workspaceId: null, payload: {}, dedupeKey: "k", maxAttempts: 2 });
      await enqueue(sql, { kind: "prune_events", workspaceId: null, payload: {}, dedupeKey: "k", maxAttempts: 2 });
    });
    const [{ n }] = await asSystem((sql) => sql.query<{ n: number }>(`SELECT count(*)::int n FROM jobs`));
    expect(n).toBe(1);
    let job = (await claim())!;
    expect(await fail(job, new Error("boom"))).toBe(false);
    expect(await claim()).toBeNull(); // backoff: not due yet
    await asSystem((sql) => sql.query(`UPDATE jobs SET run_at = now()`));
    job = (await claim())!;
    expect(await fail(job, new Error("boom again"))).toBe(true);
    const [row] = await asSystem((sql) => sql.query<{ status: string; last_error: string }>(`SELECT status, last_error FROM jobs`));
    expect(row).toEqual({ status: "dead", last_error: "boom again" });
  });
});

describe("worker", () => {
  it("keeps running uptime checks while a model call hangs", async () => {
    const s = await setup("Slow AI");
    await addProvider(s.ctx, { kind: "openai", model: "gpt-6.2-sol", api_key: "sk-test-key-123456789" });
    await ingest({ workspaceId: s.ws.id, projectId: s.projectId }, [{ source: "sentry", kind: "error", externalId: "event:slow", fingerprint: "sentry:slow", title: "Error: slow", occurredAt: new Date() }]);
    const { id } = await createCheck(s.ctx, s.projectId, { url: `${site.url}/health`, interval_seconds: 60 });
    const stop = new AbortController();
    let asked!: () => void;
    const modelCalled = new Promise<void>((r) => (asked = r));
    let answer!: (r: Response) => void;
    const hanging = new Promise<Response>((r) => (answer = r));
    const f = (async (u: RequestInfo | URL, init?: RequestInit) => (String(u).includes("api.openai.com") ? (asked(), hanging) : fetch(u, init))) as typeof fetch;
    process.env.UPTIME_WORKER_POLL_MS = "20";
    const running = loop(stop.signal, { fetch: f, log: () => {} });
    await modelCalled;
    const results = async () => (await asSystem((sql) => sql.query<{ n: number }>(`SELECT count(*)::int n FROM check_results WHERE check_id=$1`, [id])))[0].n;
    const before = await results();
    await asSystem((sql) => sql.query(`UPDATE checks SET next_run_at = now() WHERE id=$1`, [id]));
    await expect.poll(results, { timeout: 5000 }).toBeGreaterThan(before);
    expect((await asSystem((sql) => sql.query(`SELECT 1 FROM jobs WHERE kind='diagnose_issue' AND status='running'`))).length).toBe(1); // still waiting
    answer(new Response("{}", { status: 401 }));
    stop.abort();
    await running;
    delete process.env.UPTIME_WORKER_POLL_MS;
  });

  it("shows on the issue that a diagnosis gave up, also when the worker died", async () => {
    const s = await setup("Gave up");
    await addProvider(s.ctx, { kind: "openai", model: "gpt-6.2-sol", api_key: "sk-test-key-123456789" });
    await asSystem((sql) => sql.query(`DELETE FROM jobs`));
    const [{ issueId }] = await ingest({ workspaceId: s.ws.id, projectId: s.projectId }, [{ source: "sentry", kind: "error", externalId: "event:g", fingerprint: "sentry:g", title: "Error: g", occurredAt: new Date() }]);
    await asSystem((sql) => sql.query(`UPDATE jobs SET max_attempts = 1`));
    await runOne({ fetch: (async () => new Response("busy", { status: 503 })) as typeof fetch, log: () => {} });
    const [d] = await latestDiagnoses(s.ctx, issueId!);
    expect(d).toMatchObject({ status: "failed" });
    expect(d.error).toMatch(/Gave up after 1 attempts.*503/);
    // a job that was running when its worker died is neither run again past its limit nor left "running"
    await asSystem((sql) => sql.query(`UPDATE jobs SET status='running', locked_until = now() - interval '1 minute'`));
    expect(await claim()).toBeNull();
    expect(await reapExpired()).toHaveLength(1);
  });
});
