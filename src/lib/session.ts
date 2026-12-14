import "server-only";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { SESSION_DAYS, userFromSession, type User } from "./auth";
import { asSystem } from "./db";
import { FLOW_SECONDS } from "./integrations/github-app";
import { trustedProxyHops } from "./proxy-hops";
import { requireMember, workspacesForUser, type Ctx, type Role } from "./workspaces";

const SESSION_COOKIE = "uptime_session";
const WS_COOKIE = "uptime_ws";
const GITHUB_COOKIE = "uptime_github";

const secure = () => process.env.NODE_ENV === "production" && (process.env.UPTIME_PUBLIC_URL ?? "").startsWith("https://");

export async function setSessionCookie(token: string) {
  (await cookies()).set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: secure(),
    path: "/",
    maxAge: SESSION_DAYS * 86400,
  });
}

export async function clearSessionCookie() {
  (await cookies()).delete(SESSION_COOKIE);
}

export async function sessionToken() {
  return (await cookies()).get(SESSION_COOKIE)?.value;
}

export async function currentUser(): Promise<User | null> {
  return userFromSession(await sessionToken());
}

export async function requireUser(): Promise<User> {
  const u = await currentUser();
  if (!u) redirect("/login");
  return u;
}

/**
 * Each trusted proxy appends the address it saw, so only entries counted from the right can be believed.
 * Without a proxy the client's own header is dropped (instrumentation.ts) and Next.js fills in the socket address.
 */
export async function clientIp() {
  const chain = (await headers()).get("x-forwarded-for")?.split(",") ?? [];
  return chain.at(-Math.max(1, trustedProxyHops()))?.trim() || "local";
}

export async function setWorkspaceCookie(id: string) {
  (await cookies()).set(WS_COOKIE, id, { httpOnly: true, sameSite: "lax", secure: secure(), path: "/", maxAge: 365 * 86400 });
}

/** Encrypted state of a "Connect GitHub" round trip. Lax, so it survives the redirect back from github.com. */
export async function setGithubFlowCookie(value: string | null) {
  (await cookies()).set(GITHUB_COOKIE, value ?? "", { httpOnly: true, sameSite: "lax", secure: secure(), path: "/", maxAge: value ? FLOW_SECONDS : 0 });
}

export async function githubFlowCookie() {
  return (await cookies()).get(GITHUB_COOKIE)?.value;
}

export type AppSession = { user: User; ctx: Ctx; workspaces: Array<{ id: string; name: string; role: Role }> };

/** Authenticated user + current workspace (cookie, else first). Redirects to sign-in / onboarding. */
export async function requireWorkspace(min: Role = "member"): Promise<AppSession> {
  const user = await requireUser();
  const workspaces = await workspacesForUser(user.id);
  if (!workspaces.length) redirect("/app/onboarding");
  const wanted = (await cookies()).get(WS_COOKIE)?.value;
  const ws = workspaces.find((w) => w.id === wanted) ?? workspaces[0];
  const ctx = await requireMember(user.id, ws.id, min);
  return { user, ctx, workspaces };
}

/** For deep links (e.g. MCP issue URLs): resolve the owning workspace, then check membership. */
export async function requireWorkspaceOf(table: "issues" | "projects", id: string, min: Role = "member"): Promise<AppSession> {
  const user = await requireUser();
  const [row] = /^[0-9a-f-]{36}$/i.test(id)
    ? await asSystem((sql) => sql.query<{ workspace_id: string }>(`SELECT workspace_id FROM ${table} WHERE id=$1`, [id]))
    : [];
  if (!row) notFound();
  const workspaces = await workspacesForUser(user.id);
  if (!workspaces.some((w) => w.id === row.workspace_id)) notFound(); // same 404 as a missing id: don't reveal existence
  const ctx = await requireMember(user.id, row.workspace_id, min);
  return { user, ctx, workspaces };
}
