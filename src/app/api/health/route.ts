import { db } from "@/lib/db";

export async function GET() {
  try {
    const d = await db();
    await d.query("SELECT 1");
    return Response.json({ ok: true, database: d.kind });
  } catch {
    return Response.json({ ok: false, database: "unavailable" }, { status: 503 });
  }
}
