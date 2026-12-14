import { createPublicKey, createVerify, generateKeyPairSync } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { buildIssueEvidence } from "@/lib/ai/evidence";
import { encrypt } from "@/lib/crypto";
import { asSystem } from "@/lib/db";
import { connectIntegration, createIssueOnGithub, githubAccess, listIntegrations } from "@/lib/integrations";
import { disconnectGithubAccount, finishGithubConnect, githubPicker, listGithubAccounts, ownGithubApp, removeGithubApp, startGithubConnect } from "@/lib/integrations/github-app";
import { ingest } from "@/lib/ingest";
import { normalizeSentry } from "@/lib/integrations/sentry";
import { normalizeVercel } from "@/lib/integrations/vercel";
import { freshDb, sentryErrorPayload, setup, stubFetch, vercelPayload } from "./helpers";

const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048, privateKeyEncoding: { type: "pkcs1", format: "pem" }, publicKeyEncoding: { type: "spki", format: "pem" } });

beforeAll(async () => {
  vi.stubEnv("GITHUB_APP_CLIENT_ID", "Iv1.test");
  vi.stubEnv("GITHUB_APP_CLIENT_SECRET", "app-secret");
  vi.stubEnv("GITHUB_APP_SLUG", "uptime-test");
  vi.stubEnv("GITHUB_APP_PRIVATE_KEY", Buffer.from(privateKey).toString("base64"));
  await freshDb();
});
afterAll(() => vi.unstubAllEnvs());

type Call = { url: string; auth?: string; body?: Record<string, unknown> };
let calls: Call[] = [];
beforeEach(() => void (calls = []));

/** GitHub with one installation (42) whose user can see acme/app and acme/site. */
function github(installations: unknown[] = [{ id: 42, account: { login: "acme" } }]) {
  const reply = (make: () => unknown) => (url: string, init?: RequestInit) => {
    calls.push({ url, auth: (init?.headers as Record<string, string>)?.authorization, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return Response.json(make());
  };
  return stubFetch({
    "login/oauth/access_token": reply(() => ({ access_token: "ghu_user" })),
    "/user/installations/42/repositories": reply(() => ({ repositories: [{ full_name: "acme/site" }, { full_name: "acme/app" }] })),
    "/user/installations": reply(() => ({ installations })),
    "/app/installations/42/access_tokens": reply(() => ({ token: "ghs_minted" })),
    "/repos/acme/app/issues": reply(() => ({ html_url: "https://github.com/acme/app/issues/9", number: 9 })),
    "/repos/acme/app/commits": reply(() => [{ sha: "a".repeat(40), html_url: "x", commit: { message: "Refactor checkout" } }]),
    "/repos/acme/app": reply(() => ({ full_name: "acme/app", private: true, default_branch: "main" })),
  });
}

const query = (url: string) => new URL(url).searchParams;
type S = Awaited<ReturnType<typeof setup>>;
async function connect(s: S, f = github()) {
  const start = await startGithubConnect(s.ctx, "/app/projects/new");
  return finishGithubConnect(new URLSearchParams({ code: "c", state: query(start.url).get("state")! }), start.cookie!, s.user.id, f);
}

describe("connect flow", () => {
  it("authorizes with PKCE, then stores the repositories the user can see and no token", async () => {
    const s = await setup("flow");
    const start = await startGithubConnect(s.ctx, "/app/projects/new");
    expect(start.url).toMatch(/^https:\/\/github\.com\/login\/oauth\/authorize\?/);
    expect(query(start.url).get("code_challenge_method")).toBe("S256");
    expect(start.cookie).not.toContain(s.user.id); // encrypted

    const done = await connect(s);
    expect(done).toEqual({ url: "http://localhost:3000/app/projects/new?github=connected", cookie: null });
    expect(calls[0].body).toMatchObject({ client_secret: "app-secret", code: "c" });
    expect(await githubPicker(s.ctx)).toEqual({ firstTime: false, accounts: 1, repos: ["acme/app", "acme/site"] });
    const rows = await asSystem((sql) => sql.query(`SELECT * FROM github_installations`));
    expect(JSON.stringify(rows)).not.toContain("ghu_");
  });

  it("rejects a wrong state, a missing cookie, another user and an expired flow without calling GitHub", async () => {
    const s = await setup("bad");
    const other = await setup("bad-other");
    const start = await startGithubConnect(s.ctx, "/app/settings");
    const good = new URLSearchParams({ code: "c", state: query(start.url).get("state")! });
    const stale = encrypt(JSON.stringify({ state: "s", verifier: "v", userId: s.user.id, workspaceId: s.ws.id, next: "/app/settings", exp: Date.now() - 1 }));
    const results = await Promise.all([
      finishGithubConnect(new URLSearchParams({ code: "c", state: "wrong" }), start.cookie!, s.user.id, github()),
      finishGithubConnect(new URLSearchParams({ code: "c" }), start.cookie!, s.user.id, github()),
      finishGithubConnect(good, undefined, s.user.id, github()),
      finishGithubConnect(good, "garbage", s.user.id, github()),
      finishGithubConnect(good, start.cookie!, other.user.id, github()),
      finishGithubConnect(new URLSearchParams({ code: "c", state: "s" }), stale, s.user.id, github()),
    ]);
    for (const r of results) expect(r).toEqual({ url: "http://localhost:3000/app/settings?github=expired", cookie: null });
    expect(calls).toEqual([]);
    expect(await listGithubAccounts(s.ctx)).toEqual([]);
  });

  it("sends a user without an installation to install, then back through authorize", async () => {
    const s = await setup("install");
    const install = await connect(s, github([]));
    expect(install.url).toMatch(/^https:\/\/github\.com\/apps\/uptime-test\/installations\/new\?state=/);
    // GitHub returns with a forgeable installation_id and no code: nothing is stored yet
    const again = await finishGithubConnect(new URLSearchParams({ installation_id: "999", setup_action: "install" }), install.cookie!, s.user.id, github());
    expect(again.url).toContain("/login/oauth/authorize?");
    expect(await listGithubAccounts(s.ctx)).toEqual([]);
    await finishGithubConnect(new URLSearchParams({ code: "c", state: query(again.url).get("state")!, installation_id: "999" }), again.cookie!, s.user.id, github());
    expect((await listGithubAccounts(s.ctx)).map((a) => a.installation_id)).toEqual(["42"]); // not 999
  });

  it("reports cancel and owner approval, and rejects demoted admins and outside return paths", async () => {
    const s = await setup("misc");
    const start = await startGithubConnect(s.ctx, "https://evil.example");
    const state = query(start.url).get("state")!;
    expect((await finishGithubConnect(new URLSearchParams({ error: "access_denied", state }), start.cookie!, s.user.id, github())).url).toBe("http://localhost:3000/app/settings?github=cancelled");
    expect((await finishGithubConnect(new URLSearchParams({ setup_action: "request" }), start.cookie!, s.user.id, github())).url).toContain("github=pending");
    await expect(startGithubConnect({ ...s.ctx, role: "member" }, "/app")).rejects.toThrow(/admin/);
    await asSystem((sql) => sql.query(`UPDATE workspace_members SET role='member' WHERE user_id=$1`, [s.user.id]));
    expect((await connect(s)).url).toContain("github=failed");
    expect(await listGithubAccounts(s.ctx)).toEqual([]);
  });
});

describe("using a connected account", () => {
  it("mints a one-repo token for the project, issue creation and diagnosis evidence", async () => {
    const s = await setup("use");
    await connect(s);
    calls = [];
    const f = github();
    await connectIntegration(s.ctx, s.projectId, "github", { repo: "acme/app" }, f);

    const mint = calls[0];
    expect(mint.body).toEqual({ repositories: ["app"] });
    const [h, p, sig] = mint.auth!.replace("Bearer ", "").split(".");
    expect(createVerify("RSA-SHA256").update(`${h}.${p}`).verify(createPublicKey(publicKey), sig, "base64url")).toBe(true);
    const claims = JSON.parse(Buffer.from(p, "base64url").toString());
    expect(claims.iss).toBe("Iv1.test");
    expect(claims.exp - claims.iat).toBeLessThanOrEqual(600);
    expect(calls[1].auth).toBe("Bearer ghs_minted");

    const [ig] = await listIntegrations(s.ctx, s.projectId);
    expect(ig).toMatchObject({ status: "connected", has_api_token: false, config: { repo: "acme/app", installation_id: "42" } });

    const target = { workspaceId: s.ws.id, projectId: s.projectId };
    await ingest(target, normalizeVercel(vercelPayload("evt_gh", "deployment.succeeded", "dpl_gh", "a".repeat(40)), { vercelProjectId: null }));
    const [r] = await ingest(target, normalizeSentry(sentryErrorPayload("gh-1", "77"), new Headers({ "sentry-hook-resource": "error" })));
    await asSystem((sql) => sql.query(`UPDATE deployments SET ready_at = now() - interval '5 minutes' WHERE project_id=$1`, [s.projectId]));

    calls = [];
    const ev = await buildIssueEvidence(s.ws.id, r.issueId!, f);
    expect(ev.items.filter((i) => i.type === "commit")).toHaveLength(1);
    expect(calls.find((c) => c.url.includes("/commits"))!.auth).toBe("Bearer ghs_minted");

    calls = [];
    expect((await createIssueOnGithub(s.ctx, r.issueId!, { title: "Fix checkout", body: "details" }, f)).number).toBe(9);
    expect(calls.at(-1)!.auth).toBe("Bearer ghs_minted");
  });

  it("keeps projects working when the app is reinstalled under a new id", async () => {
    const s = await setup("again");
    await connect(s);
    await connectIntegration(s.ctx, s.projectId, "github", { repo: "acme/app" }, github());
    const reinstalled = stubFetch({
      "login/oauth/access_token": () => Response.json({ access_token: "ghu_user" }),
      "/user/installations/43/repositories": () => Response.json({ repositories: [{ full_name: "acme/app" }] }),
      "/user/installations": () => Response.json({ installations: [{ id: 43, account: { login: "acme" } }] }),
      "/app/installations/43/access_tokens": () => Response.json({ token: "ghs_new" }),
    });
    await connect(s, reinstalled);
    expect((await listGithubAccounts(s.ctx)).map((a) => a.installation_id)).toEqual(["43"]);
    expect(await githubAccess(s.ws.id, s.projectId, reinstalled)).toEqual({ token: "ghs_new", repo: "acme/app" });
  });

  it("refuses repositories the user could not see, and other workspaces' accounts", async () => {
    const a = await setup("ten-a");
    const b = await setup("ten-b");
    await connect(a);
    calls = [];
    await expect(connectIntegration(a.ctx, a.projectId, "github", { repo: "acme/secret" }, github())).rejects.toThrow(/Connect a GitHub account/);
    await expect(connectIntegration(b.ctx, b.projectId, "github", { repo: "acme/app" }, github())).rejects.toThrow(/Connect a GitHub account/);
    expect(calls).toEqual([]);
    expect(await listGithubAccounts(b.ctx)).toEqual([]);
    const [acct] = await listGithubAccounts(a.ctx);
    await expect(disconnectGithubAccount(b.ctx, acct.id)).rejects.toThrow(/not found/);
  });

  it("disconnecting removes dependent project connections but keeps pasted tokens", async () => {
    const s = await setup("off");
    await connect(s);
    await connectIntegration(s.ctx, s.projectId, "github", { repo: "acme/app" }, github());
    const [acct] = await listGithubAccounts(s.ctx);
    await disconnectGithubAccount(s.ctx, acct.id);
    expect(await listIntegrations(s.ctx, s.projectId)).toEqual([]);

    await connect(s);
    await connectIntegration(s.ctx, s.projectId, "github", { token: "github_pat_" + "x".repeat(30), repo: "acme/app" }, github());
    await disconnectGithubAccount(s.ctx, (await listGithubAccounts(s.ctx))[0].id);
    expect(await listIntegrations(s.ctx, s.projectId)).toHaveLength(1);
  });
});

describe("workspace's own app, when the server has none", () => {
  beforeEach(() => void vi.stubEnv("GITHUB_APP_CLIENT_ID", ""));
  afterEach(() => void vi.stubEnv("GITHUB_APP_CLIENT_ID", "Iv1.test"));

  const withCreate = () => {
    const rest = github();
    return (async (input: string, init?: RequestInit) => {
      if (!input.includes("/app-manifests/")) return rest(input, init);
      calls.push({ url: input });
      return Response.json({ id: 1, slug: "uptime-own", client_id: "Iv1.own", client_secret: "own-secret", webhook_secret: null, pem: privateKey }, { status: 201 });
    }) as typeof fetch;
  };
  async function create(s: S) {
    const start = await startGithubConnect(s.ctx, "/app/projects/new");
    return finishGithubConnect(new URLSearchParams({ code: "m1", state: query(start.url).get("state")! }), start.cookie!, s.user.id, withCreate());
  }

  it("posts a manifest, stores the credentials encrypted and continues to a connected project", async () => {
    const s = await setup("own");
    expect((await githubPicker(s.ctx)).firstTime).toBe(true);
    const start = await startGithubConnect(s.ctx, "/app/projects/new");
    expect(start.url).toMatch(/^https:\/\/github\.com\/settings\/apps\/new\?state=/);
    const m = JSON.parse(start.manifest!);
    expect(m).toMatchObject({ redirect_url: "http://localhost:3000/api/github/callback", default_permissions: { metadata: "read", contents: "read", issues: "write" } });
    expect(m.name.length).toBeLessThanOrEqual(34);

    const install = await create(s);
    expect(install.url).toMatch(/^https:\/\/github\.com\/apps\/uptime-own\/installations\/new\?/);
    const rows = JSON.stringify(await asSystem((sql) => sql.query(`SELECT * FROM github_apps`)));
    expect(rows).not.toMatch(/own-secret|PRIVATE KEY/);

    const auth = await finishGithubConnect(new URLSearchParams({ setup_action: "install" }), install.cookie!, s.user.id, github());
    expect(query(auth.url).get("client_id")).toBe("Iv1.own");
    calls = [];
    const done = await finishGithubConnect(new URLSearchParams({ code: "c", state: query(auth.url).get("state")! }), auth.cookie!, s.user.id, github());
    expect(done.url).toContain("github=connected");
    expect(calls[0].body).toMatchObject({ client_id: "Iv1.own", client_secret: "own-secret" });
    expect(await githubPicker(s.ctx)).toMatchObject({ firstTime: false, accounts: 1 });

    // a shared app configured later must not take over this workspace's installations
    vi.stubEnv("GITHUB_APP_CLIENT_ID", "Iv1.test");
    calls = [];
    await connectIntegration(s.ctx, s.projectId, "github", { repo: "acme/app" }, github());
    expect(JSON.parse(Buffer.from(calls[0].auth!.split(".")[1], "base64url").toString()).iss).toBe("Iv1.own");
  });

  it("does not redeem the code for a wrong state, a missing code, another user or a demoted admin", async () => {
    const s = await setup("own-bad");
    const other = await setup("own-other");
    const start = await startGithubConnect(s.ctx, "/app/settings");
    const good = new URLSearchParams({ code: "m1", state: query(start.url).get("state")! });
    const finish = async (q: URLSearchParams, user = s.user.id) => (await finishGithubConnect(q, start.cookie!, user, withCreate())).url;
    expect(await finish(new URLSearchParams({ code: "m1", state: "wrong" }))).toContain("github=expired");
    expect(await finish(new URLSearchParams())).toContain("github=expired");
    expect(await finish(good, other.user.id)).toContain("github=expired");
    await asSystem((sql) => sql.query(`UPDATE workspace_members SET role='member' WHERE user_id=$1`, [s.user.id]));
    expect(await finish(good)).toContain("github=failed");
    expect(calls).toEqual([]);
    expect(await ownGithubApp(s.ctx)).toBeNull();
  });

  it("keeps the app private to its workspace, and removing it keeps pasted tokens", async () => {
    const a = await setup("own-a");
    const b = await setup("own-b");
    await create(a);
    await connect(a);
    await connectIntegration(a.ctx, a.projectId, "github", { repo: "acme/app" }, github());
    expect(await ownGithubApp(b.ctx)).toBeNull();
    expect((await startGithubConnect(b.ctx, "/app")).manifest).toBeDefined();
    await expect(removeGithubApp(b.ctx)).rejects.toThrow(/no GitHub app/);
    await expect(removeGithubApp({ ...a.ctx, role: "member" })).rejects.toThrow(/admin/);

    await removeGithubApp(a.ctx);
    expect(await listIntegrations(a.ctx, a.projectId)).toEqual([]);
    expect(await githubPicker(a.ctx)).toEqual({ firstTime: true, accounts: 0, repos: [] });

    await create(a);
    await connectIntegration(a.ctx, a.projectId, "github", { token: "github_pat_" + "x".repeat(30), repo: "acme/app" }, github());
    await removeGithubApp(a.ctx);
    expect(await listIntegrations(a.ctx, a.projectId)).toHaveLength(1);
  });
});
