import { createHash, createSign, randomBytes } from "node:crypto";
import { z } from "zod";
import { audit } from "../audit";
import { decrypt, encrypt, randomToken, safeEqual } from "../crypto";
import { AppError, notFound } from "../errors";
import { withWorkspace } from "../db";
import { requireMember, requireRole, tx, type Ctx } from "../workspaces";
import { API, headers } from "./github";
import { httpJson, publicUrl, type Fetch } from "./http";

// "Connect GitHub" button. Each workspace creates its own GitHub App from a manifest the first time,
// unless the server operator registered a shared one in GITHUB_APP_* (docs/SELF_HOSTING.md).

type App = { clientId: string; clientSecret: string; slug: string; privateKey: string };

function envApp(): App | null {
  const clientId = process.env.GITHUB_APP_CLIENT_ID;
  const clientSecret = process.env.GITHUB_APP_CLIENT_SECRET;
  const slug = process.env.GITHUB_APP_SLUG;
  const key = process.env.GITHUB_APP_PRIVATE_KEY;
  if (!clientId || !clientSecret || !slug || !key) return null;
  // base64 of the .pem file, or the PEM itself
  const privateKey = key.includes("BEGIN") ? key.replaceAll("\\n", "\n") : Buffer.from(key, "base64").toString("utf8");
  return { clientId, clientSecret, slug, privateKey };
}

/** The workspace's own app wins: its installations would stop working if a shared app were configured later. */
async function findApp(workspaceId: string): Promise<App | null> {
  const [own] = await withWorkspace(workspaceId, (sql) => sql.query<{ slug: string; credentials_enc: string }>(`SELECT slug, credentials_enc FROM github_apps`));
  return own ? { slug: own.slug, ...(JSON.parse(decrypt(own.credentials_enc)) as Omit<App, "slug">) } : envApp();
}

async function requireApp(workspaceId: string) {
  const app = await findApp(workspaceId);
  if (!app) throw new AppError("This workspace has no GitHub app. Click Connect GitHub to create one.");
  return app;
}

// ── connect flow ────────────────────────────────────────────────────────

export const FLOW_SECONDS = 15 * 60;
export type GithubResult = "connected" | "cancelled" | "expired" | "pending" | "failed";
/** Where to send the browser, and the flow cookie to set (null clears it). With `manifest`, POST it to `url`. */
type Step = { url: string; cookie: string | null; manifest?: string };
type Flow = { to: "create" | "authorize" | "install"; state: string; verifier: string; userId: string; workspaceId: string; next: string; exp: number };

const callbackUrl = () => `${publicUrl()}/api/github/callback`;
const back = (next: string, result: GithubResult): Step => ({ url: `${publicUrl()}${next}?github=${result}`, cookie: null });

async function step(wanted: "authorize" | "install", who: Pick<Flow, "userId" | "workspaceId" | "next">): Promise<Step> {
  const app = await findApp(who.workspaceId);
  const to = app ? wanted : "create";
  const flow: Flow = { userId: who.userId, workspaceId: who.workspaceId, next: who.next, to, state: randomToken(), verifier: randomToken(), exp: Date.now() + FLOW_SECONDS * 1000 };
  const cookie = encrypt(JSON.stringify(flow));
  const q = new URLSearchParams({ state: flow.state });
  if (!app) return { url: `https://github.com/settings/apps/new?${q}`, cookie, manifest: manifest() };
  if (to === "authorize") {
    q.set("client_id", app.clientId);
    q.set("redirect_uri", callbackUrl());
    q.set("code_challenge", createHash("sha256").update(flow.verifier).digest("base64url"));
    q.set("code_challenge_method", "S256");
  }
  const base = to === "authorize" ? "https://github.com/login/oauth/authorize" : `https://github.com/apps/${encodeURIComponent(app.slug)}/installations/new`;
  return { url: `${base}?${q}`, cookie };
}

/** https://docs.github.com/en/apps/sharing-github-apps/registering-a-github-app-from-a-manifest */
function manifest() {
  return JSON.stringify({
    name: `uptime-${randomBytes(5).toString("hex")}`, // unique on GitHub, and publicly visible: never the workspace name
    description: "Lets one Uptime workspace read commits and create issues you approve.",
    url: publicUrl(),
    redirect_url: callbackUrl(),
    callback_urls: [callbackUrl()],
    setup_url: callbackUrl(),
    setup_on_update: true,
    public: true, // a private app can't be installed on an organization. Strangers' installations are never accepted below.
    default_permissions: { metadata: "read", contents: "read", issues: "write" },
  });
}

/** Authorize first, not install: GitHub does not send people back from the install page if the app is already installed. */
export async function startGithubConnect(ctx: Ctx, next: string, to: "authorize" | "install" = "authorize"): Promise<Step> {
  requireRole(ctx, "admin");
  if (ctx.actor.type !== "user" || !ctx.actor.id) throw new AppError("Sign in to connect GitHub");
  return step(to, { userId: ctx.actor.id, workspaceId: ctx.workspaceId, next: /^\/app(\/[\w-]+)*$/.test(next) ? next : "/app/settings" });
}

function readFlow(cookie: string | undefined): Flow | null {
  try {
    return cookie ? (JSON.parse(decrypt(cookie)) as Flow) : null;
  } catch {
    return null;
  }
}

/**
 * GET /api/github/callback: reached after creating the app and after authorizing (with `code`), and after installing (without).
 * `installation_id` in the URL can be forged, so it is ignored; installations come from the user's own token.
 */
export async function finishGithubConnect(params: URLSearchParams, cookie: string | undefined, userId: string, fetchImpl: Fetch = fetch): Promise<Step> {
  const flow = readFlow(cookie);
  if (!flow || flow.userId !== userId) return back("/app/settings", "expired");
  if (flow.exp < Date.now()) return back(flow.next, "expired");
  if (params.get("setup_action") === "request") return back(flow.next, "pending");

  const code = params.get("code");
  if (!code && !params.get("error") && flow.to !== "create") return step("authorize", flow); // back from the install page
  if (!safeEqual(params.get("state") ?? "", flow.state)) return back(flow.next, "expired");
  if (!code) return back(flow.next, params.get("error") === "access_denied" ? "cancelled" : "failed");

  try {
    const ctx = await requireMember(userId, flow.workspaceId, "admin");
    if (flow.to === "create") {
      await createApp(ctx, code, fetchImpl);
      return await step("install", flow);
    }
    const found = await userInstallations(fetchImpl, await exchangeCode(fetchImpl, await requireApp(flow.workspaceId), code, flow.verifier));
    if (!found.length) return await step("install", flow);
    await saveInstallations(ctx, found);
    return back(flow.next, "connected");
  } catch (e) {
    console.error(JSON.stringify({ component: "github-connect", workspace: flow.workspaceId, error: e instanceof Error ? e.message : String(e) }));
    return back(flow.next, "failed");
  }
}

/** Trade the one-time manifest code for the new app's credentials. */
async function createApp(ctx: Ctx, code: string, fetchImpl: Fetch) {
  const r = z
    .object({ slug: z.string().min(1), client_id: z.string().min(1), client_secret: z.string().min(1), pem: z.string().includes("PRIVATE KEY") })
    .parse(await httpJson(fetchImpl, `${API}/app-manifests/${encodeURIComponent(code)}/conversions`, { method: "POST", headers: { accept: "application/vnd.github+json", "user-agent": "uptime-maintenance" } }));
  await tx(ctx, async (sql) => {
    // two admins can finish at once: keep the first app, the other one stays unused on GitHub
    const [row] = await sql.query(
      `INSERT INTO github_apps(workspace_id, slug, credentials_enc) VALUES ($1,$2,$3) ON CONFLICT (workspace_id) DO NOTHING RETURNING slug`,
      [ctx.workspaceId, r.slug, encrypt(JSON.stringify({ clientId: r.client_id, clientSecret: r.client_secret, privateKey: r.pem }))],
    );
    if (row) await audit(sql, ctx.workspaceId, ctx.actor, "github.app_create", undefined, { app: r.slug });
  });
}

async function exchangeCode(fetchImpl: Fetch, app: App, code: string, verifier: string) {
  const r = await httpJson<{ access_token?: string; error?: string }>(fetchImpl, "https://github.com/login/oauth/access_token", {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ client_id: app.clientId, client_secret: app.clientSecret, code, redirect_uri: callbackUrl(), code_verifier: verifier }),
  });
  if (!r.access_token) throw new Error(`GitHub code exchange failed: ${r.error ?? "no token"}`); // GitHub reports errors with HTTP 200
  return r.access_token;
}

type Found = { id: string; login: string; repos: string[] };

async function pages<T>(fetchImpl: Fetch, url: string, token: string, key: string): Promise<T[]> {
  const out: T[] = [];
  // shortcut: first 1000 items only, add search to the picker if an account needs more
  for (let page = 1; page <= 10; page++) {
    const r = await httpJson<Record<string, T[]>>(fetchImpl, `${url}?per_page=100&page=${page}`, { headers: headers(token) });
    out.push(...r[key]);
    if (r[key].length < 100) break;
  }
  return out;
}

async function userInstallations(fetchImpl: Fetch, token: string): Promise<Found[]> {
  type Installation = { id: number; account: { login?: string; slug?: string } | null; suspended_at?: string | null };
  const found: Found[] = [];
  for (const i of await pages<Installation>(fetchImpl, `${API}/user/installations`, token, "installations")) {
    if (i.suspended_at) continue;
    // only repositories this user can see, which may be fewer than the installation covers
    const repos = await pages<{ full_name: string }>(fetchImpl, `${API}/user/installations/${i.id}/repositories`, token, "repositories");
    found.push({ id: String(i.id), login: i.account?.login ?? i.account?.slug ?? "GitHub", repos: repos.map((r) => r.full_name).sort((a, b) => a.localeCompare(b)) });
  }
  return found;
}

async function saveInstallations(ctx: Ctx, found: Found[]) {
  await tx(ctx, async (sql) => {
    for (const f of found) {
      // reinstalling the app gives the same account a new id: move its projects over, then drop the old row
      await sql.query(
        `UPDATE integrations SET config = jsonb_set(config, '{installation_id}', to_jsonb($2::text))
         WHERE kind='github' AND config->>'installation_id' IN (SELECT installation_id FROM github_installations WHERE account_login=$1 AND installation_id<>$2)`,
        [f.login, f.id],
      );
      await sql.query(`DELETE FROM github_installations WHERE account_login=$1 AND installation_id<>$2`, [f.login, f.id]);
      await sql.query(
        `INSERT INTO github_installations(workspace_id, installation_id, account_login, repos) VALUES ($1,$2,$3,$4)
         ON CONFLICT (workspace_id, installation_id) DO UPDATE SET account_login=EXCLUDED.account_login, repos=EXCLUDED.repos, updated_at=now()`,
        [ctx.workspaceId, f.id, f.login, JSON.stringify(f.repos)],
      );
    }
    await audit(sql, ctx.workspaceId, ctx.actor, "github.account_connect", undefined, { accounts: found.map((f) => f.login) });
  });
}

// ── connected accounts ──────────────────────────────────────────────────

export type GithubAccount = { id: string; installation_id: string; account_login: string; repos: string[]; updated_at: Date };

export async function listGithubAccounts(ctx: Ctx): Promise<GithubAccount[]> {
  return tx(ctx, (sql) => sql.query<GithubAccount>(`SELECT id, installation_id, account_login, repos, updated_at FROM github_installations ORDER BY account_login`));
}

/** The workspace's own app, if it created one. */
export async function ownGithubApp(ctx: Ctx): Promise<{ slug: string } | null> {
  const [app] = await tx(ctx, (sql) => sql.query<{ slug: string }>(`SELECT slug FROM github_apps`));
  return app ?? null;
}

export type GithubPicker = { firstTime: boolean; accounts: number; repos: string[] };

/** Everything a form needs to offer "Connect GitHub" or a repository list. `firstTime`: connecting also creates the app. */
export async function githubPicker(ctx: Ctx): Promise<GithubPicker> {
  const accounts = await listGithubAccounts(ctx);
  return { firstTime: !envApp() && !(await ownGithubApp(ctx)), accounts: accounts.length, repos: [...new Set(accounts.flatMap((a) => a.repos))] };
}

/** Installation that gives this workspace access to a repository, or null. */
export async function installationFor(ctx: Ctx, repo: string): Promise<string | null> {
  return (await listGithubAccounts(ctx)).find((a) => a.repos.includes(repo))?.installation_id ?? null;
}

/** Forget an account, and the project connections that depend on it. */
export async function disconnectGithubAccount(ctx: Ctx, id: string) {
  requireRole(ctx, "admin");
  const rowId = z.string().uuid().parse(id);
  await tx(ctx, async (sql) => {
    const [a] = await sql.query<{ installation_id: string; account_login: string }>(`DELETE FROM github_installations WHERE id=$1 RETURNING installation_id, account_login`, [rowId]);
    if (!a) throw notFound("GitHub account not found");
    await sql.query(`DELETE FROM integrations WHERE kind='github' AND config->>'installation_id'=$1`, [a.installation_id]);
    await audit(sql, ctx.workspaceId, ctx.actor, "github.account_disconnect", undefined, { account: a.account_login });
  });
}

/** Forget the workspace's own app, for starting over after it was deleted on GitHub. Pasted tokens are kept. */
export async function removeGithubApp(ctx: Ctx) {
  requireRole(ctx, "admin");
  await tx(ctx, async (sql) => {
    const [app] = await sql.query<{ slug: string }>(`DELETE FROM github_apps RETURNING slug`);
    if (!app) throw notFound("This workspace has no GitHub app");
    await sql.query(`DELETE FROM integrations WHERE kind='github' AND config->>'installation_id' IS NOT NULL`);
    await sql.query(`DELETE FROM github_installations`);
    await audit(sql, ctx.workspaceId, ctx.actor, "github.app_remove", undefined, { app: app.slug });
  });
}

// ── tokens ──────────────────────────────────────────────────────────────

const b64 = (v: object) => Buffer.from(JSON.stringify(v)).toString("base64url");

function appJwt(app: App) {
  const now = Math.floor(Date.now() / 1000);
  // backdated a minute for clock drift; GitHub allows at most 10 minutes
  const body = `${b64({ alg: "RS256", typ: "JWT" })}.${b64({ iat: now - 60, exp: now + 540, iss: app.clientId })}`;
  return `${body}.${createSign("RSA-SHA256").update(body).sign(app.privateKey, "base64url")}`;
}

/** One-hour token limited to a single repository. */
export async function installationToken(fetchImpl: Fetch, workspaceId: string, installationId: string, repo: string): Promise<string> {
  const r = await httpJson<{ token: string }>(fetchImpl, `${API}/app/installations/${installationId}/access_tokens`, {
    method: "POST",
    headers: { ...headers(appJwt(await requireApp(workspaceId))), "content-type": "application/json" },
    body: JSON.stringify({ repositories: [repo.split("/")[1]] }),
  });
  return r.token;
}
