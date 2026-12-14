import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { AppError, publicMessage } from "../errors";
import { hit } from "../ratelimit";
import { ctxFromApiToken } from "../workspaces";
import { createMcpServer } from "./server";

/** Stateless Streamable HTTP: authenticate the bearer token, build a workspace-bound server, handle one request. */
export async function handleMcp(req: Request): Promise<Response> {
  let ctx;
  try {
    ctx = await ctxFromApiToken(req.headers.get("authorization"));
  } catch (e) {
    return Response.json(
      { jsonrpc: "2.0", error: { code: -32001, message: publicMessage(e) }, id: null },
      { status: e instanceof AppError ? e.status : 401, headers: { "www-authenticate": 'Bearer realm="uptime"' } },
    );
  }
  if (!(await hit(`mcp:${ctx.actor.id}`, 120, 60))) return Response.json({ jsonrpc: "2.0", error: { code: -32002, message: "Rate limit exceeded" }, id: null }, { status: 429 });
  const server = createMcpServer(ctx);
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  try {
    return await transport.handleRequest(req);
  } finally {
    // stateless: nothing to keep after the response
    void server.close();
  }
}
