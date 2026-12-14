import { beforeAll, describe, expect, it } from "vitest";
import { POST as webhook } from "@/app/api/webhooks/[source]/[id]/route";
import { signUp } from "@/lib/auth";
import { addProvider } from "@/lib/ai/settings";
import { latestDiagnoses } from "@/lib/ai/diagnose";
import { asSystem } from "@/lib/db";
import { connectIntegration, createIssueOnGithub, listIntegrations, revealWebhookSecret } from "@/lib/integrations";
import { getIssue, reportFix, transition } from "@/lib/issues";
import { verifyIssue } from "@/lib/verify";
import { createProject, listProjects, projectDeployments } from "@/lib/projects";
import { createWorkspace, requireMember } from "@/lib/workspaces";
import { drain } from "@/worker/runner";
import { freshDb, sentryErrorPayload, sentryIssuePayload, sentrySig, setup, stubFetch, vercelPayload, vercelSig } from "./helpers";

const quiet = { log: () => {} };
const hook = (source: string, id: string, body: unknown, headers: Record<string, string>) => {
  const raw = JSON.stringify(body);
  const sig: Record<string, string> = source === "sentry" ? { "sentry-hook-signature": sentrySig(raw, headers.secret) } : { "x-vercel-signature": vercelSig(raw, headers.secret) };
  const { secret: _, ...rest } = headers;
  return webhook(new Request(`http://x/api/webhooks/${source}/${id}`, { method: "POST", body: raw, headers: { ...rest, ...sig } }), { params: Promise.resolve({ source, id }) });
};

beforeAll(freshDb);

describe("Journey 1: new user", () => {
  it("sign up → create workspace → create project → connect GitHub → view dashboard", async () => {
    const { user } = await signUp({ email: "founder@example.com", password: "a-long-password" });
    const ws = await createWorkspace(user.id, "Founder Co");
    const ctx = await requireMember(user.id, ws.id, "owner");
    const { id: projectId } = await createProject(ctx, { name: "Checkout app", production_url: "https://checkout.example.com", repo_full_name: "https://github.com/founder/checkout.git" });

    let authHeader = "";
    const gh = stubFetch({ "api.github.com/repos/founder/checkout": (_u, init) => { authHeader = (init!.headers as Record<string, string>).authorization; return Response.json({ full_name: "founder/checkout", private: true, default_branch: "main" }); } });
    const r = await connectIntegration(ctx, projectId, "github", { token: "github_pat_" + "x".repeat(30) }, gh);
    expect(r.detail).toContain("founder/checkout");
    expect(authHeader).toMatch(/^Bearer github_pat_/);

    const [ig] = await listIntegrations(ctx, projectId);
    expect(ig).toMatchObject({ kind: "github", status: "connected", has_api_token: true });
    expect(JSON.stringify(ig)).not.toContain("github_pat_"); // secrets never leave the server

    const [p] = await listProjects(ctx);
    expect(p).toMatchObject({ name: "Checkout app", repo_full_name: "founder/checkout", integrations: ["github"], health: "unknown" });
  });
});

describe("Journey 2: production error → diagnosis", () => {
  it("Sentry webhook → issue → AI diagnosis (mock model) → issue open with diagnosis", async () => {
    const s = await setup("J2");
    await addProvider(s.ctx, { kind: "mock", model: "mock-diagnosis-v1" });
    const { id } = await connectIntegration(s.ctx, s.projectId, "sentry", { client_secret: "j2-client-secret-xxxxxxxx" });
    const res = await hook("sentry", id, sentryIssuePayload("777"), { secret: "j2-client-secret-xxxxxxxx", "sentry-hook-resource": "issue" });
    expect(res.status).toBe(202);
    await hook("sentry", id, sentryErrorPayload("ev-1", "777"), { secret: "j2-client-secret-xxxxxxxx", "sentry-hook-resource": "error" });

    expect(await drain(quiet)).toBeGreaterThan(0);
    const [p] = await listProjects(s.ctx);
    expect(p.open_issues).toBe(1);
    const issueRow = (await asSystem((sql) => sql.query<{ id: string }>(`SELECT id FROM issues WHERE workspace_id=$1`, [s.ws.id])))[0];
    const issue = await getIssue(s.ctx, issueRow.id);
    expect(issue).toMatchObject({ status: "open", occurrences: 1, severity: "medium" }); // both webhooks report the first occurrence
    const [d] = await latestDiagnoses(s.ctx, issue.id);
    expect(d).toMatchObject({ status: "ok", provider_kind: "mock", trigger: "auto_new" });
    expect(d.output!.confidence).toBe("low");

    // repeated occurrences do not trigger more model calls
    await hook("sentry", id, sentryErrorPayload("ev-2", "777"), { secret: "j2-client-secret-xxxxxxxx", "sentry-hook-resource": "error" });
    await drain(quiet);
    expect(await latestDiagnoses(s.ctx, issue.id)).toHaveLength(1);
  });
});

describe("Journey 4: deployment verification", () => {
  async function arrange(name: string) {
    const s = await setup(name);
    const sentry = await connectIntegration(s.ctx, s.projectId, "sentry", { client_secret: "sentry-secret-xxxxxxxxxx" });
    const vercel = await connectIntegration(s.ctx, s.projectId, "vercel", { webhook_secret: "vercel-secret-xx" });
    const before = new Date(Date.now() - 60 * 60e3);
    await hook("sentry", sentry.id, sentryErrorPayload("old-1", "55", before), { secret: "sentry-secret-xxxxxxxxxx", "sentry-hook-resource": "error" });
    const [{ id: issueId }] = await asSystem((sql) => sql.query<{ id: string }>(`SELECT id FROM issues WHERE workspace_id=$1`, [s.ws.id]));
    await reportFix(s.ctx, issueId, { summary: "Guard against missing session", commit_sha: "abc1234def" }, "user");
    const ready = new Date(Date.now() + 1); // Postgres has microseconds, Date only milliseconds: stay after the report
    const res = await hook("vercel", vercel.id, vercelPayload(`evt-${name}`, "deployment.succeeded", `dpl-${name}`, "abc1234def", ready.getTime()), { secret: await revealWebhookSecret(s.ctx, vercel.id) });
    expect(res.status).toBe(202);
    return { s, sentry, issueId, ready };
  }

  it("new deployment → pending → observation passes → verified resolved", async () => {
    const { s, issueId } = await arrange("J4a");
    let issue = await getIssue(s.ctx, issueId);
    expect(issue).toMatchObject({ status: "fix_in_progress", verification: "pending" });
    expect((await projectDeployments(s.ctx, s.projectId))[0].status).toBe("ready");

    expect((await verifyIssue(s.ws.id, issueId)).outcome).toBe("not_due"); // window still open
    const r = await verifyIssue(s.ws.id, issueId, new Date(Date.now() + 31 * 60e3));
    expect(r.outcome).toBe("passed");
    issue = await getIssue(s.ctx, issueId);
    expect(issue).toMatchObject({ status: "resolved", resolution: "verified", verification: "passed" });
    expect(issue.verification_note).toMatch(/no uptime checks configured/);
  });

  it("recurrence after the fix deploy → reopened, verification failed", async () => {
    const { s, sentry, issueId } = await arrange("J4b");
    await hook("sentry", sentry.id, sentryErrorPayload("new-1", "55", new Date(Date.now() + 1000)), { secret: "sentry-secret-xxxxxxxxxx", "sentry-hook-resource": "error" });
    const issue = await getIssue(s.ctx, issueId);
    expect(issue).toMatchObject({ status: "reopened", verification: "failed" });
    expect((await verifyIssue(s.ws.id, issueId, new Date(Date.now() + 31 * 60e3))).outcome).toBe("skipped");
  });

  it("observation window scales with how rarely the error happens", async () => {
    const s = await setup("J4d");
    const sentry = await connectIntegration(s.ctx, s.projectId, "sentry", { client_secret: "sentry-secret-xxxxxxxxxx" });
    const t0 = Date.now() - 24 * 3600e3;
    for (const [i, at] of [t0, t0 + 12 * 3600e3].entries())
      await hook("sentry", sentry.id, sentryErrorPayload(`rare-${i}`, "99", new Date(at)), { secret: "sentry-secret-xxxxxxxxxx", "sentry-hook-resource": "error" });
    const [{ id }] = await asSystem((sql) => sql.query<{ id: string }>(`SELECT id FROM issues WHERE workspace_id=$1`, [s.ws.id]));
    const r = await reportFix(s.ctx, id, { summary: "fix", deployed: true }, "user");
    expect(r.verification).toBe("pending");
    expect((await verifyIssue(s.ws.id, id, new Date(Date.now() + 31 * 60e3))).outcome).toBe("not_due");
    expect((await verifyIssue(s.ws.id, id, new Date(Date.now() + 37 * 3600e3))).outcome).toBe("passed");
  });

  it("manual resolution is distinguished from verified resolution, and new errors reopen it", async () => {
    const s = await setup("J4c");
    const sentry = await connectIntegration(s.ctx, s.projectId, "sentry", { client_secret: "sentry-secret-xxxxxxxxxx" });
    await hook("sentry", sentry.id, sentryErrorPayload("m-1", "66"), { secret: "sentry-secret-xxxxxxxxxx", "sentry-hook-resource": "error" });
    const [{ id }] = await asSystem((sql) => sql.query<{ id: string }>(`SELECT id FROM issues WHERE workspace_id=$1`, [s.ws.id]));
    await transition(s.ctx, id, "resolve_manual");
    expect(await getIssue(s.ctx, id)).toMatchObject({ status: "resolved", resolution: "manual", verification: "none" });
    await expect(transition(s.ctx, id, "resolve_manual")).rejects.toThrow(/Cannot/);
    await hook("sentry", sentry.id, sentryErrorPayload("m-2", "66"), { secret: "sentry-secret-xxxxxxxxxx", "sentry-hook-resource": "error" });
    expect(await getIssue(s.ctx, id)).toMatchObject({ status: "reopened", resolution: null });
  });
});

describe("GitHub issue creation (explicit authorization)", () => {
  it("creates once, records the URL, and explains missing permissions", async () => {
    const s = await setup("GH");
    const f = stubFetch({
      "api.github.com/repos/acme/app/issues": (_u, init) => { expect(init!.method).toBe("POST"); return Response.json({ html_url: "https://github.com/acme/app/issues/7", number: 7 }); },
      "api.github.com/repos/acme/app": () => Response.json({ full_name: "acme/app", private: false, default_branch: "main" }),
    });
    await connectIntegration(s.ctx, s.projectId, "github", { token: "github_pat_" + "y".repeat(30) }, f);
    const sentry = await connectIntegration(s.ctx, s.projectId, "sentry", { client_secret: "sentry-secret-xxxxxxxxxx" });
    await hook("sentry", sentry.id, sentryErrorPayload("g-1", "88"), { secret: "sentry-secret-xxxxxxxxxx", "sentry-hook-resource": "error" });
    const [{ id }] = await asSystem((sql) => sql.query<{ id: string }>(`SELECT id FROM issues WHERE workspace_id=$1`, [s.ws.id]));
    const r = await createIssueOnGithub(s.ctx, id, { title: "Fix checkout crash", body: "details" }, f);
    expect(r.url).toBe("https://github.com/acme/app/issues/7");
    expect((await getIssue(s.ctx, id)).github_issue_url).toBe(r.url);
    await expect(createIssueOnGithub(s.ctx, id, { title: "again", body: "x" }, f)).rejects.toThrow(/already exists/);
  });
});
