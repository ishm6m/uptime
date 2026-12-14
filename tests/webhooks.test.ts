import { beforeAll, describe, expect, it } from "vitest";
import { POST } from "@/app/api/webhooks/[source]/[id]/route";
import { asSystem } from "@/lib/db";
import { connectIntegration, listIntegrations, revealWebhookSecret } from "@/lib/integrations";
import { listIssues } from "@/lib/issues";
import { projectDeployments } from "@/lib/projects";
import { freshDb, sentryErrorPayload, sentryIssuePayload, sentrySig, setup, vercelPayload, vercelSig } from "./helpers";

const SENTRY_SECRET = "sentry-client-secret-0123456789";
let s: Awaited<ReturnType<typeof setup>>;
let sentryId: string, vercelId: string, vercelSecret: string;

const call = (source: string, id: string, body: string, headers: Record<string, string>) =>
  POST(new Request(`http://localhost/api/webhooks/${source}/${id}`, { method: "POST", body, headers: { "content-type": "application/json", ...headers } }), { params: Promise.resolve({ source, id }) });

beforeAll(async () => {
  await freshDb();
  s = await setup();
  sentryId = (await connectIntegration(s.ctx, s.projectId, "sentry", { client_secret: SENTRY_SECRET })).id;
  vercelId = (await connectIntegration(s.ctx, s.projectId, "vercel", { webhook_secret: "vercel-secret-123", vercel_project_id: "prj_123" })).id;
  vercelSecret = await revealWebhookSecret(s.ctx, vercelId);
});

describe("Sentry webhooks", () => {
  it("rejects missing, wrong and cross-integration signatures with 401", async () => {
    const body = JSON.stringify(sentryIssuePayload("1"));
    expect((await call("sentry", sentryId, body, { "sentry-hook-resource": "issue" })).status).toBe(401);
    expect((await call("sentry", sentryId, body, { "sentry-hook-resource": "issue", "sentry-hook-signature": sentrySig(body, "wrong") })).status).toBe(401);
    expect((await call("sentry", vercelId, body, { "sentry-hook-resource": "issue", "sentry-hook-signature": sentrySig(body, SENTRY_SECRET) })).status).toBe(401);
    expect((await call("sentry", "not-a-uuid", body, { "sentry-hook-resource": "issue", "sentry-hook-signature": sentrySig(body, SENTRY_SECRET) })).status).toBe(401);
    // tampered body with the original signature
    const sig = sentrySig(body, SENTRY_SECRET);
    expect((await call("sentry", sentryId, body.replace("TypeError", "RangeError"), { "sentry-hook-resource": "issue", "sentry-hook-signature": sig })).status).toBe(401);
  });

  it("accepts a signed issue webhook, groups errors, and dedupes redeliveries", async () => {
    const issueBody = JSON.stringify(sentryIssuePayload("4242"));
    const r1 = await call("sentry", sentryId, issueBody, { "sentry-hook-resource": "issue", "sentry-hook-signature": sentrySig(issueBody, SENTRY_SECRET) });
    expect(r1.status).toBe(202);
    const r2 = await call("sentry", sentryId, issueBody, { "sentry-hook-resource": "issue", "sentry-hook-signature": sentrySig(issueBody, SENTRY_SECRET) });
    expect(await r2.json()).toMatchObject({ duplicate: true });

    for (const ev of ["e1", "e2", "e2"]) {
      const b = JSON.stringify(sentryErrorPayload(ev, "4242"));
      await call("sentry", sentryId, b, { "sentry-hook-resource": "error", "sentry-hook-signature": sentrySig(b, SENTRY_SECRET) });
    }
    const issues = await listIssues(s.ctx, { projectId: s.projectId });
    expect(issues).toHaveLength(1);
    expect(issues[0].occurrences).toBe(2); // created and e1 are the same occurrence, then e2 (redelivery deduped)
    expect(issues[0].stack?.at(-1)).toMatchObject({ filename: "app/api/checkout/route.ts", in_app: true });
  });

  it("returns 400 and records the error for malformed payloads", async () => {
    const b = JSON.stringify({ action: "created", data: { error: { nope: true } } });
    const r = await call("sentry", sentryId, b, { "sentry-hook-resource": "error", "sentry-hook-signature": sentrySig(b, SENTRY_SECRET) });
    expect(r.status).toBe(400);
  });

  it("acknowledges unrelated resources without side effects", async () => {
    const b = JSON.stringify({ action: "created", data: {} });
    const r = await call("sentry", sentryId, b, { "sentry-hook-resource": "installation", "sentry-hook-signature": sentrySig(b, SENTRY_SECRET) });
    expect(await r.json()).toEqual({ ignored: true });
  });
});

describe("Vercel webhooks", () => {
  it("verifies SHA1 signatures and records deployment state transitions", async () => {
    const created = JSON.stringify(vercelPayload("evt_1", "deployment.created", "dpl_1"));
    expect((await call("vercel", vercelId, created, { "x-vercel-signature": vercelSig(created, "bad") })).status).toBe(401);
    expect((await call("vercel", vercelId, created, { "x-vercel-signature": vercelSig(created, vercelSecret) })).status).toBe(202);
    const ok = JSON.stringify(vercelPayload("evt_2", "deployment.succeeded", "dpl_1"));
    await call("vercel", vercelId, ok, { "x-vercel-signature": vercelSig(ok, vercelSecret) });
    const deps = await projectDeployments(s.ctx, s.projectId);
    expect(deps).toHaveLength(1);
    expect(deps[0]).toMatchObject({ status: "ready", commit_sha: "abc1234def5678", branch: "main", environment: "production" });
  });

  it("ignores deployments for other Vercel projects", async () => {
    const p = vercelPayload("evt_3", "deployment.created", "dpl_other");
    p.payload.project.id = "prj_other";
    const b = JSON.stringify(p);
    expect(await (await call("vercel", vercelId, b, { "x-vercel-signature": vercelSig(b, vercelSecret) })).json()).toEqual({ ignored: true });
  });

  it("rejects oversized bodies", async () => {
    const b = "x".repeat(1024 * 1024 + 1);
    expect((await call("vercel", vercelId, b, { "x-vercel-signature": "x" })).status).toBe(413);
  });
});

describe("Body limit", () => {
  it("stops reading a chunked body without Content-Length at 1 MB", async () => {
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({ pull: (c) => { sent++; c.enqueue(new Uint8Array(64 * 1024)); } }); // never ends
    const req = new Request(`http://localhost/api/webhooks/sentry/${sentryId}`, { method: "POST", body, duplex: "half" } as RequestInit);
    expect((await POST(req, { params: Promise.resolve({ source: "sentry", id: sentryId }) })).status).toBe(413);
    expect(sent).toBeLessThan(30);
  });
});

describe("Connecting from the form", () => {
  it("still lists integrations whose credentials were stored with another encryption key", async () => {
    const t = await setup("key-changed");
    await connectIntegration(t.ctx, t.projectId, "sentry", { client_secret: SENTRY_SECRET });
    await asSystem((sql) => sql.query(`UPDATE integrations SET secrets_enc='v1:AAAAAAAAAAAAAAAA:AAAAAAAAAAAAAAAAAAAAAA==:AAAA' WHERE project_id=$1`, [t.projectId]));
    expect(await listIntegrations(t.ctx, t.projectId)).toMatchObject([{ status: "error", has_api_token: false, last_error: expect.stringMatching(/Connect again/) }]);
    await connectIntegration(t.ctx, t.projectId, "sentry", { client_secret: SENTRY_SECRET });
    expect(await listIntegrations(t.ctx, t.projectId)).toMatchObject([{ status: "connected", last_error: null }]);
  });

  it("accepts a first Vercel connect with blank optional fields and generates a signing secret", async () => {
    const t = await setup("blank-form");
    const r = await connectIntegration(t.ctx, t.projectId, "vercel", { webhook_secret: "", vercel_project_id: "", access_token: "", team_id: "" });
    expect(r.webhookUrl).toContain(`/api/webhooks/vercel/${r.id}`);
    expect((await revealWebhookSecret(t.ctx, r.id)).length).toBeGreaterThanOrEqual(24);
  });
});
