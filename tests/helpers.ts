import { createHmac } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { signUp } from "@/lib/auth";
import { createTestDb, setDb, type Db } from "@/lib/db";
import { createProject } from "@/lib/projects";
import { createWorkspace, requireMember, type Ctx } from "@/lib/workspaces";

/** Fresh in-memory Postgres (PGlite) with migrations, installed as the process db. */
export async function freshDb(): Promise<Db> {
  const d = await createTestDb();
  setDb(d);
  return d;
}

let n = 0;
/** user + workspace (owner) + project */
export async function setup(name = "Acme") {
  const { user, token } = await signUp({ email: `user${++n}-${Date.now()}@example.com`, password: "a-long-password" }, `ip-${n}`);
  const ws = await createWorkspace(user.id, name);
  const ctx: Ctx = await requireMember(user.id, ws.id, "owner");
  const project = await createProject(ctx, { name: `${name} app`, production_url: "https://app.example.com", repo_full_name: "acme/app" });
  return { user, token, ws, ctx, projectId: project.id };
}

export const sentrySig = (body: string, secret: string) => createHmac("sha256", secret).update(body).digest("hex");
export const vercelSig = (body: string, secret: string) => createHmac("sha1", secret).update(body).digest("hex");

/** Local HTTP server for fakes (Ollama, uptime targets). */
export async function fakeServer(handler: (req: IncomingMessage, body: string, res: ServerResponse) => void) {
  const srv = createServer((req, res) => {
    let body = "";
    req.on("data", (c) => (body += c));
    req.on("end", () => handler(req, body, res));
  });
  await new Promise<void>((r) => srv.listen(0, "127.0.0.1", r));
  const { port } = srv.address() as AddressInfo;
  return { url: `http://127.0.0.1:${port}`, close: () => new Promise<void>((r) => srv.close(() => r())) };
}

/** fetch stub that routes by URL substring. Unmatched calls fail loudly. */
export function stubFetch(routes: Record<string, (url: string, init?: RequestInit) => Response | Promise<Response>>): typeof fetch {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input instanceof Request ? input.url : input);
    const key = Object.keys(routes).find((k) => url.includes(k));
    if (!key) throw new Error(`Unexpected fetch in test: ${url}`);
    return routes[key](url, init);
  }) as typeof fetch;
}

export const sentryIssuePayload = (id: string, title = "TypeError: Cannot read properties of undefined (reading 'id')") => ({
  action: "created",
  installation: { uuid: "inst-1" },
  data: {
    issue: {
      id, title, culprit: "app/api/checkout/route.ts in POST", shortId: "APP-1", level: "error", status: "unresolved",
      firstSeen: new Date().toISOString(), lastSeen: new Date().toISOString(), web_url: `https://sentry.io/organizations/acme/issues/${id}/`,
      metadata: { type: "TypeError", value: "Cannot read properties of undefined (reading 'id')" }, project: { slug: "app" },
    },
  },
});

export const sentryErrorPayload = (eventId: string, issueId: string, at = new Date()) => ({
  action: "created",
  data: {
    error: {
      event_id: eventId, issue_id: issueId, title: "TypeError: Cannot read properties of undefined (reading 'id')",
      culprit: "app/api/checkout/route.ts in POST", level: "error", environment: "production", datetime: at.toISOString(),
      web_url: `https://sentry.io/organizations/acme/issues/${issueId}/events/${eventId}/`, release: "abc1234",
      request: { url: "https://app.example.com/api/checkout", method: "POST" },
      exception: { values: [{ type: "TypeError", value: "Cannot read properties of undefined (reading 'id')", stacktrace: { frames: [
        { filename: "node_modules/next/dist/server.js", function: "handle", lineno: 10, in_app: false },
        { filename: "app/api/checkout/route.ts", function: "POST", lineno: 42, in_app: true },
      ] } }] },
    },
  },
});

export const vercelPayload = (id: string, type: string, deploymentId: string, sha = "abc1234def5678", createdAt = Date.now()) => ({
  id, type, createdAt,
  payload: {
    deployment: { id: deploymentId, url: "app-abc.vercel.app", name: "app", meta: { githubCommitSha: sha, githubCommitMessage: "Refactor checkout session handling", githubCommitRef: "main", githubCommitAuthorLogin: "dev" } },
    project: { id: "prj_123" }, target: "production", links: { deployment: "https://vercel.com/acme/app/dpl" },
  },
});
