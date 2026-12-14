import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { beforeAll, describe, expect, it } from "vitest";
import { POST } from "@/app/api/mcp/route";
import { ingest } from "@/lib/ingest";
import { auditLog, createApiToken, ctxFromApiToken } from "@/lib/workspaces";
import { createMcpServer } from "@/lib/mcp/server";
import { freshDb, setup } from "./helpers";

let s: Awaited<ReturnType<typeof setup>>;
let other: Awaited<ReturnType<typeof setup>>;
let token: string;
let issueId: string;
let otherIssueId: string;

async function client(t: string) {
  const ctx = await ctxFromApiToken(`Bearer ${t}`);
  const [a, b] = InMemoryTransport.createLinkedPair();
  await createMcpServer(ctx).connect(a);
  const c = new Client({ name: "test", version: "1" });
  await c.connect(b);
  return c;
}

beforeAll(async () => {
  await freshDb();
  s = await setup("Main");
  other = await setup("Other");
  token = (await createApiToken(s.ctx, "claude")).token;
  [{ issueId: issueId! }] = (await ingest({ workspaceId: s.ws.id, projectId: s.projectId }, [{ source: "sentry", kind: "error", externalId: "e1", fingerprint: "sentry:1", title: "Error: boom", level: "fatal", occurredAt: new Date(), stack: [{ filename: "src/a.ts", function: "f", lineno: 1, in_app: true }] }])) as Array<{ issueId: string }>;
  [{ issueId: otherIssueId! }] = (await ingest({ workspaceId: other.ws.id, projectId: other.projectId }, [{ source: "sentry", kind: "error", externalId: "e1", fingerprint: "sentry:9", title: "Secret other error", occurredAt: new Date() }])) as Array<{ issueId: string }>;
});

describe("MCP tools", () => {
  it("lists exactly the eight documented tools with output schemas", async () => {
    const c = await client(token);
    const { tools } = await c.listTools();
    expect(tools.map((t) => t.name).sort()).toEqual(["create_investigation", "get_deployment_history", "get_fix_packet", "get_issue_details", "get_project_health", "list_open_issues", "list_projects", "report_fix_result"]);
    expect(tools.every((t) => t.outputSchema)).toBe(true);
  });

  it("Journey 3: agent retrieves health, issue, fix packet, investigates and reports a fix", async () => {
    const c = await client(token);
    const projects = (await c.callTool({ name: "list_projects", arguments: {} })).structuredContent as { projects: Array<{ id: string; health: string }> };
    expect(projects.projects).toHaveLength(1);
    expect(projects.projects[0].health).toBe("critical"); // fatal → critical issue

    const hr = await c.callTool({ name: "get_project_health", arguments: { project_id: s.projectId } });
    if (hr.isError) throw new Error(JSON.stringify(hr.content));
    const health = hr.structuredContent as { top_issues: Array<{ id: string }> };
    expect(health.top_issues[0].id).toBe(issueId);

    const details = (await c.callTool({ name: "get_issue_details", arguments: { issue_id: issueId } })).structuredContent as { issue: { stack: string[] }; diagnosis: unknown };
    expect(details.issue.stack[0]).toContain("src/a.ts:1");
    expect(details.diagnosis).toBeNull();

    const packet = (await c.callTool({ name: "get_fix_packet", arguments: { issue_id: issueId } })).structuredContent as { markdown: string };
    expect(packet.markdown).toContain("Error: boom");

    const inv = (await c.callTool({ name: "create_investigation", arguments: { issue_id: issueId, notes: "Looking at src/a.ts" } })).structuredContent as { issue_status: string };
    expect(inv.issue_status).toBe("investigating");

    const fix = (await c.callTool({ name: "report_fix_result", arguments: { issue_id: issueId, summary: "Handle undefined input", commit_sha: "abc1234" } })).structuredContent as { status: string; verification: string };
    expect(fix).toMatchObject({ status: "fix_in_progress", verification: "none" });

    const actions = (await auditLog(s.ctx)).map((a) => `${a.actor_type}:${a.action}`);
    expect(actions).toContain("token:issue.fix_reported");
    expect(actions).toContain("token:issue.investigation_created");
  });

  it("cannot read other workspaces' issues and validates input", async () => {
    const c = await client(token);
    const r = await c.callTool({ name: "get_issue_details", arguments: { issue_id: otherIssueId } });
    expect(r.isError).toBe(true);
    expect(JSON.stringify(r.content)).toContain("Issue not found");
    expect(JSON.stringify(r.content)).not.toContain("Secret other error");
    const bad = await c.callTool({ name: "get_issue_details", arguments: { issue_id: "nope" } });
    expect(bad.isError).toBe(true);
  });
});

describe("MCP over HTTP (/api/mcp)", () => {
  it("rejects missing and invalid tokens with 401", async () => {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    const r = await POST(new Request("http://localhost/api/mcp", { method: "POST", body, headers: { "content-type": "application/json", accept: "application/json, text/event-stream" } }));
    expect(r.status).toBe(401);
    const r2 = await POST(new Request("http://localhost/api/mcp", { method: "POST", body, headers: { authorization: "Bearer upt_invalidinvalidinvalidinvalid", "content-type": "application/json", accept: "application/json, text/event-stream" } }));
    expect(r2.status).toBe(401);
  });

  it("serves a real MCP client through the route handler", async () => {
    const routeFetch = (async (url: RequestInfo | URL, init?: RequestInit) => POST(new Request(url, init))) as typeof fetch;
    const transport = new StreamableHTTPClientTransport(new URL("http://localhost/api/mcp"), { fetch: routeFetch, requestInit: { headers: { authorization: `Bearer ${token}` } } });
    const c = new Client({ name: "claude-code-sim", version: "1" });
    await c.connect(transport);
    const r = await c.callTool({ name: "list_open_issues", arguments: {} });
    expect((r.structuredContent as { issues: unknown[] }).issues).toHaveLength(1);
    await c.close();
  });
});
