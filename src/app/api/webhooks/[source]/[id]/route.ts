import { handleWebhook } from "@/lib/integrations";

export async function POST(req: Request, ctx: { params: Promise<{ source: string; id: string }> }) {
  const { source, id } = await ctx.params;
  try {
    return await handleWebhook(source, id, req);
  } catch (e) {
    console.error(JSON.stringify({ component: "webhook", source, integration: id, error: e instanceof Error ? e.message : String(e) }));
    return Response.json({ error: "internal error" }, { status: 500 }); // provider will retry; ingestion is idempotent
  }
}
