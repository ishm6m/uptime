import { beforeAll, describe, expect, it } from "vitest";
import { POST } from "@/app/api/webhooks/[source]/[id]/route";
import { asSystem } from "@/lib/db";
import { ingest } from "@/lib/ingest";
import { connectIntegration, listIntegrations } from "@/lib/integrations";
import { fixStages, getIssue, issueTimeline, listIssues, markFixDeployed, reportFix, transition } from "@/lib/issues";
import { projectDeployments } from "@/lib/projects";
import { verifyIssue } from "@/lib/verify";
import { freshDb, sentryErrorPayload, sentryIssuePayload, sentrySig, setup, stubFetch, vercelPayload, vercelSig } from "./helpers";

const SECRET = "sentry-client-secret-0123456789";
const MIN = 60e3;
const ago = (ms: number) => new Date(Date.now() - ms);
const later = (ms = 31 * MIN) => new Date(Date.now() + ms);
const noFetch = stubFetch({});

async function send(source: "sentry" | "vercel", id: string, body: unknown, resource = "issue") {
  const raw = JSON.stringify(body);
  const headers: Record<string, string> = source === "sentry" ? { "sentry-hook-resource": resource, "sentry-hook-signature": sentrySig(raw, SECRET), "request-id": crypto.randomUUID() } : { "x-vercel-signature": vercelSig(raw, SECRET) };
  const res = await POST(new Request(`http://x/api/webhooks/${source}/${id}`, { method: "POST", body: raw, headers }), { params: Promise.resolve({ source, id }) });
  return { status: res.status, body: await res.json() };
}

const issueHook = (id: string, action: string, extra: Record<string, unknown> = {}) => {
  const p = sentryIssuePayload(id);
  p.action = action;
  Object.assign(p.data.issue, { firstSeen: ago(60 * MIN).toISOString(), lastSeen: ago(60 * MIN).toISOString() }, extra);
  return p;
};

/** A Sentry issue that Uptime only knows through "issue created", with a fix that was just deployed. */
async function fixed(name: string, o: { token?: boolean; errorHook?: boolean; viaAlert?: boolean } = {}) {
  const s = await setup(name);
  const api = stubFetch({ "sentry.io/api/0/organizations/acme/issues/?": () => Response.json([]) });
  const { id: sentry } = await connectIntegration(s.ctx, s.projectId, "sentry", { client_secret: SECRET, ...(o.token && { auth_token: "t", org_slug: "acme" }) }, api);
  await send("sentry", sentry, issueHook("55", "created"));
  if (o.errorHook) await send("sentry", sentry, sentryErrorPayload("first", "55", ago(60 * MIN)), "error");
  if (o.viaAlert) await send("sentry", sentry, { action: "triggered", data: { event: sentryErrorPayload("first", "55", ago(60 * MIN)).data.error } }, "event_alert");
  const [{ id }] = await listIssues(s.ctx, { projectId: s.projectId });
  await reportFix(s.ctx, id, { summary: "Guard", deployed: true }, "agent");
  return { ...s, sentry, id, issue: () => getIssue(s.ctx, id) };
}
const lastSeen = (at: Date | null) => stubFetch({ "/api/0/organizations/acme/issues/55/": () => Response.json({ lastSeen: at?.toISOString() ?? null, status: "unresolved" }) });

beforeAll(async () => void (await freshDb()));

describe("verified needs evidence (Sentry)", () => {
  it("no token and no error webhooks: silence is inconclusive, the issue stays open", async () => {
    const t = await fixed("Silence");
    expect((await verifyIssue(t.ws.id, t.id, later(), noFetch)).outcome).toBe("inconclusive");
    const i = await t.issue();
    expect(i).toMatchObject({ status: "fix_in_progress", verification: "inconclusive", resolution: null, resolved_at: null });
    expect(i.verification_note).toMatch(/^Could not verify.*auth token/);
    // and it can be tried again
    expect(await markFixDeployed(t.ctx, t.id)).toMatchObject({ verification: "pending" });
  });

  it("alert-rule events do not prove that every occurrence is reported", async () => {
    const t = await fixed("Alert", { viaAlert: true });
    expect((await verifyIssue(t.ws.id, t.id, later(), noFetch)).outcome).toBe("inconclusive");
  });

  it("error webhooks arrive for this issue: their absence is evidence", async () => {
    const t = await fixed("Plan with errors", { errorHook: true });
    expect((await verifyIssue(t.ws.id, t.id, later(), noFetch)).outcome).toBe("passed");
    expect(await t.issue()).toMatchObject({ status: "resolved", resolution: "verified", verification: "passed" });
  });

  it("token: Sentry's lastSeen decides, whatever the webhooks delivered", async () => {
    const quiet = await fixed("Quiet", { token: true });
    expect((await verifyIssue(quiet.ws.id, quiet.id, later(), lastSeen(ago(60 * MIN)))).outcome).toBe("passed");
    expect((await quiet.issue()).verification_note).toMatch(/Sentry last saw this error at .* before the window started/);

    const back = await fixed("Back", { token: true, errorHook: true });
    expect((await verifyIssue(back.ws.id, back.id, later(), lastSeen(later(5 * MIN)))).outcome).toBe("failed");
    expect(await back.issue()).toMatchObject({ status: "reopened", verification: "failed", resolution: null });
    expect((await asSystem((sql) => sql.query(`SELECT 1 FROM jobs WHERE dedupe_key=$1`, [`diagnose:${back.id}`]))).length).toBe(1);

    const unknown = await fixed("No date", { token: true });
    expect((await verifyIssue(unknown.ws.id, unknown.id, later(), lastSeen(null))).outcome).toBe("inconclusive");
  });

  it("Sentry unreachable: retries, then inconclusive. Token refused: inconclusive at once", async () => {
    const t = await fixed("Down", { token: true });
    const status = (n: number) => stubFetch({ "/issues/55/": () => new Response("x", { status: n }) });
    expect((await verifyIssue(t.ws.id, t.id, later(), status(503))).outcome).toBe("not_due");
    expect(await t.issue()).toMatchObject({ verification: "pending", status: "fix_in_progress" });
    expect((await verifyIssue(t.ws.id, t.id, later(26 * 60 * MIN), status(503))).outcome).toBe("inconclusive");
    const u = await fixed("Refused", { token: true });
    expect((await verifyIssue(u.ws.id, u.id, later(), status(403))).outcome).toBe("inconclusive");
    expect((await u.issue()).verification_note).toMatch(/HTTP 403.*auth token/);
  });

  it("regressed or escalating during the window fails it; a plain unresolved blocks a pass", async () => {
    for (const substatus of ["regressed", "escalating"]) {
      const t = await fixed(substatus, { errorHook: true });
      await send("sentry", t.sentry, issueHook("55", "unresolved", { substatus }));
      expect(await t.issue()).toMatchObject({ status: "reopened", verification: "failed", occurrences: 1 });
      expect((await verifyIssue(t.ws.id, t.id, later(), noFetch)).outcome).toBe("skipped");
    }
    const t = await fixed("By hand", { errorHook: true });
    await send("sentry", t.sentry, issueHook("55", "unresolved", { substatus: "ongoing" }));
    expect(await t.issue()).toMatchObject({ verification: "pending" });
    expect((await verifyIssue(t.ws.id, t.id, later(), noFetch)).outcome).toBe("inconclusive");
  });

  it("any issue webhook with lastSeen after the fix proves a recurrence; 'resolved' in Sentry proves nothing", async () => {
    const t = await fixed("Assigned", { errorHook: true });
    await send("sentry", t.sentry, issueHook("55", "assigned", { lastSeen: later(1000).toISOString() }));
    expect(await t.issue()).toMatchObject({ status: "reopened", verification: "failed" });
    const u = await fixed("Resolved there");
    await send("sentry", u.sentry, issueHook("55", "resolved", { status: "resolved" }));
    expect(await u.issue()).toMatchObject({ status: "fix_in_progress", verification: "pending" });
  });

  it("a resolved issue reopens on a regression, once, and drops the old verified note", async () => {
    const t = await fixed("Regression", { errorHook: true });
    await verifyIssue(t.ws.id, t.id, later(), noFetch);
    await send("sentry", t.sentry, issueHook("55", "unresolved", { substatus: "regressed", lastSeen: later(1000).toISOString() }));
    const i = await t.issue();
    expect(i).toMatchObject({ status: "reopened", verification: "none", resolution: null, resolved_at: null });
    expect(i.verification_note).toMatch(/occurred again/);
    expect(i.verification_note).not.toMatch(/Verified/);
    await send("sentry", t.sentry, sentryErrorPayload("again", "55", later(1000)), "error");
    expect(await t.issue()).toMatchObject({ status: "reopened", occurrences: 2 });
  });

  it("an error event after verification replaces the old verified note too", async () => {
    const t = await fixed("Event regression", { errorHook: true });
    await verifyIssue(t.ws.id, t.id, later(), noFetch);
    await send("sentry", t.sentry, sentryErrorPayload("again", "55", later(1000)), "error");
    const i = await t.issue();
    expect(i).toMatchObject({ status: "reopened", verification: "none", resolution: null });
    expect(i.verification_note).toMatch(/^The error occurred again/);
  });
});

describe("a failing check at the end of the window", () => {
  it("waits for the next result instead of failing, and gives up as inconclusive", async () => {
    const t = await fixed("Blip", { errorHook: true });
    const [{ id: check }] = await asSystem((sql) => sql.query<{ id: string }>(`INSERT INTO checks(workspace_id, project_id, url) VALUES ($1,$2,'https://x.example') RETURNING id`, [t.ws.id, t.projectId]));
    const result = (ok: boolean) => asSystem((sql) => sql.query(`INSERT INTO check_results(workspace_id, check_id, ok, created_at) VALUES ($1,$2,$3,clock_timestamp())`, [t.ws.id, check, ok]));
    await result(false);
    const r = await verifyIssue(t.ws.id, t.id, later(), noFetch);
    expect(r.outcome).toBe("not_due");
    expect((await t.issue()).verification_note).toMatch(/check is failing.*look again/);
    const stuck = await verifyIssue(t.ws.id, t.id, later(26 * 60 * MIN), noFetch);
    expect(stuck.outcome).toBe("inconclusive");
    await markFixDeployed(t.ctx, t.id);
    await result(true);
    expect((await verifyIssue(t.ws.id, t.id, later(), noFetch)).outcome).toBe("passed");
    expect((await t.issue()).verification_note).toMatch(/1\/1 uptime checks passing/);
  });

  it("an issue found by a check that is now paused cannot be verified", async () => {
    const s = await setup("Paused");
    const [{ id: check }] = await asSystem((sql) => sql.query<{ id: string }>(`INSERT INTO checks(workspace_id, project_id, url, enabled) VALUES ($1,$2,'https://x.example',false) RETURNING id`, [s.ws.id, s.projectId]));
    const [{ issueId }] = await ingest({ workspaceId: s.ws.id, projectId: s.projectId }, [{ source: "check", kind: "error", externalId: "c1", fingerprint: `check:${check}`, title: "down", occurredAt: ago(60 * MIN) }]);
    await reportFix(s.ctx, issueId!, { summary: "Restarted", deployed: true }, "user");
    expect(await verifyIssue(s.ws.id, issueId!, later(), noFetch)).toMatchObject({ outcome: "inconclusive", reason: expect.stringMatching(/paused or deleted/) });
  });
});

describe("decisions by people clear the old verification", () => {
  it("ignore during the window, stop ignoring, reopen, resolve by hand", async () => {
    const t = await fixed("Ignore", { errorHook: true });
    await transition(t.ctx, t.id, "ignore");
    expect(await t.issue()).toMatchObject({ status: "ignored", verification: "none", verification_note: null, verify_after: null });
    await send("sentry", t.sentry, sentryErrorPayload("while-ignored", "55", later(1000)), "error");
    await send("sentry", t.sentry, issueHook("55", "unresolved", { substatus: "escalating" }));
    expect(await t.issue()).toMatchObject({ status: "ignored", verification: "none", occurrences: 2 });
    expect((await verifyIssue(t.ws.id, t.id, later(), noFetch)).outcome).toBe("skipped");
    await transition(t.ctx, t.id, "unignore");
    expect(await t.issue()).toMatchObject({ status: "open", verification: "none", verification_note: null });

    const u = await fixed("Reopen", { errorHook: true });
    await verifyIssue(u.ws.id, u.id, later(), noFetch);
    await transition(u.ctx, u.id, "reopen");
    expect(await u.issue()).toMatchObject({ status: "reopened", verification: "none", verification_note: null, resolution: null });

    const v = await fixed("Manual");
    await verifyIssue(v.ws.id, v.id, later(), noFetch);
    await transition(v.ctx, v.id, "resolve_manual");
    expect(await v.issue()).toMatchObject({ status: "resolved", resolution: "manual", verification: "none", verification_note: null });
  });
});

describe("counting and projects (Sentry)", () => {
  it("counts the first occurrence once, whichever webhook comes first", async () => {
    for (const order of ["issue first", "error first"]) {
      const s = await setup(order);
      const { id } = await connectIntegration(s.ctx, s.projectId, "sentry", { client_secret: SECRET });
      const at = ago(5 * MIN);
      const hooks = [() => send("sentry", id, issueHook("7", "created", { firstSeen: at.toISOString() })), () => send("sentry", id, sentryErrorPayload("e1", "7", at), "error")];
      for (const h of order === "issue first" ? hooks : hooks.reverse()) await h();
      const count = async () => (await listIssues(s.ctx, { projectId: s.projectId }))[0].occurrences;
      expect([order, await count()]).toEqual([order, 1]);
      await send("sentry", id, sentryErrorPayload("e2", "7", at), "error"); // same second, different event
      await send("sentry", id, sentryErrorPayload("e3", "7", ago(MIN)), "error");
      expect([order, await count()]).toEqual([order, 3]);
    }
  });

  it("raises the severity once, at 100 occurrences", async () => {
    const s = await setup("Severity");
    const t = { workspaceId: s.ws.id, projectId: s.projectId };
    const err = (n: number) => ({ source: "sentry", kind: "error" as const, externalId: `event:s${n}`, fingerprint: "sentry:sev", title: "w", level: "warning", occurredAt: ago(MIN) });
    const [{ issueId }] = await ingest(t, [err(0)]);
    await asSystem((sql) => sql.query(`UPDATE issues SET occurrences=98 WHERE id=$1`, [issueId]));
    const seen: string[] = [];
    for (const n of [1, 2, 3, 4]) {
      await ingest(t, [err(n)]);
      seen.push((await getIssue(s.ctx, issueId!)).severity);
    }
    expect(seen).toEqual(["low", "medium", "medium", "medium"]); // 99, 100, 101, 102
  });

  it("keeps only the configured Sentry project, by slug or numeric id", async () => {
    const s = await setup("Filter");
    const connect = (project?: string) => connectIntegration(s.ctx, s.projectId, "sentry", { client_secret: SECRET, project });
    const { id } = await connect("web");
    const err = (n: string, slug: string, num: number) => {
      const p = sentryErrorPayload(n, `p-${n}`);
      Object.assign(p.data.error, { project: num, url: `https://sentry.io/api/0/projects/acme/${slug}/events/${n}/` });
      return p;
    };
    const issue = (n: string, slug: string) => issueHook(n, "created", { project: { id: "12", slug } });
    expect((await send("sentry", id, err("a", "web", 12), "error")).status).toBe(202);
    expect((await send("sentry", id, err("b", "api", 13), "error")).body).toEqual({ ignored: true });
    expect((await send("sentry", id, issue("c", "web"))).status).toBe(202);
    expect((await send("sentry", id, issue("d", "api"))).body).toEqual({ ignored: true });
    await connect("13");
    expect((await send("sentry", id, err("e", "api", 13), "error")).status).toBe(202);
    expect((await send("sentry", id, err("f", "web", 12), "error")).body).toEqual({ ignored: true });
    // a payload that does not say its project is not dropped silently
    await connect("web");
    expect((await send("sentry", id, sentryErrorPayload("g", "p-g"), "error")).status).toBe(400);
    expect((await listIntegrations(s.ctx, s.projectId))[0].last_error).toMatch(/which project/);
    await connect();
    expect((await send("sentry", id, err("h", "anything", 99), "error")).status).toBe(202);
  });

  it("stores the same event in two Uptime projects, and once per project", async () => {
    const s = await setup("Two projects");
    const { createProject } = await import("@/lib/projects");
    const second = await createProject(s.ctx, { name: "Second" });
    const e = { source: "sentry", kind: "error" as const, externalId: "event:shared", fingerprint: "sentry:shared", title: "x", occurredAt: new Date() };
    expect((await ingest({ workspaceId: s.ws.id, projectId: s.projectId }, [e]))[0].duplicate).toBe(false);
    expect((await ingest({ workspaceId: s.ws.id, projectId: second.id }, [e]))[0].duplicate).toBe(false);
    expect((await ingest({ workspaceId: s.ws.id, projectId: second.id }, [e]))[0].duplicate).toBe(true);
  });
});

describe("text PostgreSQL cannot store", () => {
  it("NUL characters, broken emoji and bad dates do not lose the event", async () => {
    const s = await setup("NUL");
    const { id } = await connectIntegration(s.ctx, s.projectId, "sentry", { client_secret: SECRET });
    const p = sentryErrorPayload("nul", "9");
    Object.assign(p.data.error, { title: "bad\u0000title", datetime: "not a date", request: { url: "https://x/\u0000\ud800", method: "GET" } });
    p.data.error.exception.values[0].stacktrace.frames[0].function = "f\u0000\ud83d";
    expect((await send("sentry", id, p, "error")).status).toBe(202);
    const [i] = await listIssues(s.ctx, { projectId: s.projectId });
    expect(i.title).toBe("badtitle");
    const tl = await issueTimeline(s.ctx, i.id);
    expect(JSON.stringify(tl.events[0].payload)).not.toContain("\\u0000");
  });
});

describe("Vercel promotion", () => {
  const promoted = (evt: string, dpl: string, at: Date) => {
    const p = vercelPayload(evt, "deployment.promoted", dpl, "abc1234def", at.getTime()) as { payload: { target?: string } };
    delete p.payload.target; // Vercel sends none
    return p;
  };
  async function arrange(name: string) {
    const t = await fixed(name, { errorHook: true });
    await reportFix(t.ctx, t.id, { summary: "Not live yet" }, "agent");
    await asSystem((sql) => sql.query(`UPDATE issues SET fix_reported_at = now() - interval '30 minutes' WHERE id=$1`, [t.id]));
    const { id: vercel } = await connectIntegration(t.ctx, t.projectId, "vercel", { webhook_secret: SECRET });
    return { ...t, vercel };
  }

  it("a promoted preview becomes production, ready at the time of promotion, and starts verification", async () => {
    const t = await arrange("Preview");
    const built = vercelPayload("v1", "deployment.succeeded", "dpl_p", "abc1234def", ago(20 * MIN).getTime());
    built.payload.target = "preview";
    await send("vercel", t.vercel, built);
    expect(await t.issue()).toMatchObject({ verification: "none" });
    const at = ago(MIN);
    await send("vercel", t.vercel, promoted("v2", "dpl_p", at));
    const [d] = await projectDeployments(t.ctx, t.projectId);
    expect(d).toMatchObject({ environment: "production", status: "ready" });
    expect(new Date(d.ready_at!).getTime()).toBe(at.getTime());
    const i = await t.issue();
    expect(i.verification).toBe("pending");
    expect(new Date(i.verify_started_at!).getTime()).toBe(at.getTime());
  });

  it("restarts the window only for the deployment that started it", async () => {
    const t = await arrange("Staged");
    const started = async () => new Date((await t.issue()).verify_started_at!).getTime();
    const staged = ago(20 * MIN), live = ago(2 * MIN);
    await send("vercel", t.vercel, vercelPayload("s1", "deployment.succeeded", "dpl_s", "abc1234def", staged.getTime()));
    expect(await started()).toBe(staged.getTime());
    await send("vercel", t.vercel, promoted("s2", "dpl_s", live));
    expect(await started()).toBe(live.getTime());
    // the next release must not push the window out again
    await send("vercel", t.vercel, vercelPayload("s3", "deployment.succeeded", "dpl_next", "fff1234def", ago(MIN).getTime()));
    await send("vercel", t.vercel, promoted("s4", "dpl_next", ago(MIN / 2)));
    expect(await started()).toBe(live.getTime());
  });
});

describe("what the issue page claims", () => {
  it("keeps detected, investigated, reported, deployed and verified apart", async () => {
    const t = await fixed("Stages");
    const stages = async () => fixStages(await t.issue(), { investigation: null, fix: (await issueTimeline(t.ctx, t.id)).fixes[0] }).map((s) => s.state);
    expect(await stages()).toEqual(["done", "open", "done", "done", "open"]);
    await verifyIssue(t.ws.id, t.id, later(), noFetch);
    const last = fixStages(await t.issue(), { investigation: null, fix: null }).at(-1)!;
    expect(last).toMatchObject({ state: "open", detail: expect.stringMatching(/^Unknown/) });
    await reportFix(t.ctx, t.id, { summary: "Second try" }, "agent");
    expect(await stages()).toEqual(["done", "open", "done", "open", "open"]);
  });
});
