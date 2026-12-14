import type { Sql } from "./db";

export type Actor = { type: "user" | "token" | "system"; id: string | null };

export async function audit(
  tx: Sql,
  workspaceId: string,
  actor: Actor,
  action: string,
  target?: { type: string; id: string },
  meta: Record<string, unknown> = {},
) {
  await tx.query(
    `INSERT INTO audit_logs(workspace_id, actor_type, actor_id, action, target_type, target_id, meta) VALUES ($1,$2,$3,$4,$5,$6,$7)`,
    [workspaceId, actor.type, actor.id, action, target?.type ?? null, target?.id ?? null, JSON.stringify(meta)],
  );
}
