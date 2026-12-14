import { handleMcp } from "@/lib/mcp/http";

export const POST = (req: Request) => handleMcp(req);
export const GET = () => Response.json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed: this server is stateless, use POST" }, id: null }, { status: 405 });
export const DELETE = GET;
