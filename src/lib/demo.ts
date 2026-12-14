import { audit } from "./audit";
import { ingest, type NormalizedEvent } from "./ingest";
import { requireRole, tx, type Ctx } from "./workspaces";

export const DEMO_PROJECT_NAME = "Demo storefront (sample data)";

/**
 * A clearly labelled sample project so a new workspace can explore the product without real credentials.
 * Every row is is_demo=true, shown with a DEMO badge, excluded from nothing, and removable in one action.
 * It goes through the real ingest pipeline, so diagnoses and verification behave exactly as with real data.
 */
export async function loadDemo(ctx: Ctx) {
  requireRole(ctx, "admin");
  const existing = await tx(ctx, (sql) => sql.query<{ id: string }>(`SELECT id FROM projects WHERE is_demo LIMIT 1`));
  if (existing[0]) return existing[0].id;
  const [p] = await tx(ctx, async (sql) => {
    const rows = await sql.query<{ id: string }>(
      `INSERT INTO projects(workspace_id, name, production_url, repo_full_name, is_demo) VALUES ($1,$2,$3,$4,true) RETURNING id`,
      [ctx.workspaceId, DEMO_PROJECT_NAME, "https://storefront.example.com", "example/storefront"],
    );
    await audit(sql, ctx.workspaceId, ctx.actor, "demo.load", { type: "project", id: rows[0].id });
    return rows;
  });

  const now = Date.now();
  const at = (minAgo: number) => new Date(now - minAgo * 60e3);
  const dep = (id: string, status: "building" | "ready" | "error", minAgo: number, sha: string, msg: string): NormalizedEvent => ({
    source: "demo", kind: "deployment", externalId: `demo-dep-${id}-${status}`, isDemo: true,
    title: `Deployment ${status} · ${sha.slice(0, 7)}`, message: msg, environment: "production", occurredAt: at(minAgo),
    deployment: { externalId: `demo-${id}`, status, commitSha: sha, commitMessage: msg, branch: "main", author: "demo-user", environment: "production", url: `https://storefront-${id}.example.com` },
  });
  const checkoutStack = [
    { filename: "node_modules/next/dist/server/route-modules/app-route/module.js", function: "handle", lineno: 312, in_app: false },
    { filename: "src/lib/cart.ts", function: "getCartTotal", lineno: 27, in_app: true },
    { filename: "src/app/api/checkout/route.ts", function: "POST", lineno: 18, in_app: true },
  ];
  const err = (n: number, minAgo: number): NormalizedEvent => ({
    source: "demo", kind: "error", externalId: `demo-err-checkout-${n}`, fingerprint: "demo:checkout-undefined-items", isDemo: true,
    title: "TypeError: Cannot read properties of undefined (reading 'items')", message: "TypeError: Cannot read properties of undefined (reading 'items')",
    culprit: "src/app/api/checkout/route.ts in POST", level: "error", environment: "production", occurredAt: at(minAgo), stack: checkoutStack,
    payload: { request: { method: "POST", url: "https://storefront.example.com/api/checkout" }, release: "9f3c2ab" },
  });
  const events: NormalizedEvent[] = [
    dep("a1", "building", 2885, "5be1d04a9e", "Add product reviews section"),
    dep("a1", "ready", 2880, "5be1d04a9e", "Add product reviews section"),
    dep("b2", "building", 185, "9f3c2ab71d", "Refactor cart session handling"),
    dep("b2", "ready", 180, "9f3c2ab71d", "Refactor cart session handling"),
    ...Array.from({ length: 14 }, (_, i) => err(i, 170 - i * 11)),
    {
      source: "demo", kind: "error", externalId: "demo-err-image-1", fingerprint: "demo:image-timeout", isDemo: true,
      title: "Error: Image optimization timed out", message: "Error: Image optimization timed out after 7000ms for /products/hero.jpg",
      culprit: "next/image", level: "warning", environment: "production", occurredAt: at(1300),
    },
    dep("c3", "building", 40, "c41d9e0f22", "Update pricing copy"),
    dep("c3", "error", 38, "c41d9e0f22", "Update pricing copy"),
  ];
  await ingest({ workspaceId: ctx.workspaceId, projectId: p.id }, events);
  return p.id;
}

export async function clearDemo(ctx: Ctx) {
  requireRole(ctx, "admin");
  await tx(ctx, async (sql) => {
    const rows = await sql.query<{ id: string }>(`DELETE FROM projects WHERE is_demo RETURNING id`);
    if (rows.length) await audit(sql, ctx.workspaceId, ctx.actor, "demo.clear", undefined, { projects: rows.length });
  });
}
