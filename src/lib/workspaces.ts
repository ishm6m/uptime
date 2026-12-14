import { z } from "zod";
import { asSystem, withWorkspace, type Sql } from "./db";
import { audit, type Actor } from "./audit";
import { randomToken, sha256 } from "./crypto";
import { AppError, forbidden, unauthorized } from "./errors";

export type Role = "owner" | "admin" | "member";
const RANK: Record<Role, number> = { member: 1, admin: 2, owner: 3 };

/** Authorized context for a workspace: every service function takes one. */
export type Ctx = { workspaceId: string; actor: Actor; role: Role };

export async function createWorkspace(userId: string, name: string) {
  const n = z.string().trim().min(1, "Workspace name is required").max(80).parse(name);
  return asSystem((sql) =>
    sql.transaction(async (tx) => {
      const [ws] = await tx.query<{ id: string; name: string }>(`INSERT INTO workspaces(name) VALUES ($1) RETURNING id, name`, [n]);
      await tx.query(`INSERT INTO workspace_members(workspace_id, user_id, role) VALUES ($1,$2,'owner')`, [ws.id, userId]);
      await audit(tx, ws.id, { type: "user", id: userId }, "workspace.create", { type: "workspace", id: ws.id });
      return ws;
    }),
  );
}

export async function workspacesForUser(userId: string) {
  return asSystem((sql) =>
    sql.query<{ id: string; name: string; role: Role }>(
      `SELECT w.id, w.name, m.role FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
       WHERE m.user_id = $1 ORDER BY w.created_at`,
      [userId],
    ),
  );
}

/** Membership check (before RLS binding). Throws 403 if missing or role too low. */
export async function requireMember(userId: string, workspaceId: string, min: Role = "member"): Promise<Ctx> {
  if (!z.string().uuid().safeParse(workspaceId).success) throw forbidden();
  const [m] = await asSystem((sql) =>
    sql.query<{ role: Role }>(`SELECT role FROM workspace_members WHERE workspace_id=$1 AND user_id=$2`, [workspaceId, userId]),
  );
  if (!m) throw forbidden("You are not a member of this workspace");
  if (RANK[m.role] < RANK[min]) throw forbidden(`This action requires the ${min} role`);
  return { workspaceId, actor: { type: "user", id: userId }, role: m.role };
}

export function requireRole(ctx: Ctx, min: Role) {
  if (RANK[ctx.role] < RANK[min]) throw forbidden(`This action requires the ${min} role`);
}

export const tx = <T>(ctx: Ctx, fn: (sql: Sql) => Promise<T>) => withWorkspace(ctx.workspaceId, fn);

export async function getWorkspace(ctx: Ctx) {
  const [w] = await tx(ctx, (sql) =>
    sql.query<{ id: string; name: string; ai_enabled: boolean; observation_minutes: number }>(
      `SELECT id, name, ai_enabled, observation_minutes FROM workspaces WHERE id = $1`,
      [ctx.workspaceId],
    ),
  );
  return w;
}

const WorkspaceSettings = z.object({
  name: z.string().trim().min(1).max(80),
  ai_enabled: z.boolean(),
  observation_minutes: z.coerce.number().int().min(1).max(1440),
});

export async function updateWorkspace(ctx: Ctx, input: z.input<typeof WorkspaceSettings>) {
  requireRole(ctx, "admin");
  const s = WorkspaceSettings.parse(input);
  await tx(ctx, async (sql) => {
    await sql.query(`UPDATE workspaces SET name=$2, ai_enabled=$3, observation_minutes=$4 WHERE id=$1`, [
      ctx.workspaceId,
      s.name,
      s.ai_enabled,
      s.observation_minutes,
    ]);
    await audit(sql, ctx.workspaceId, ctx.actor, "workspace.update", undefined, s);
  });
}

export async function members(ctx: Ctx) {
  return tx(ctx, (sql) =>
    sql.query<{ user_id: string; email: string; name: string; role: Role }>(
      `SELECT m.user_id, u.email, u.name, m.role FROM workspace_members m JOIN users u ON u.id = m.user_id ORDER BY m.created_at`,
    ),
  );
}

/** Add an existing Uptime user by email, or change the role of a member. */
export async function addMember(ctx: Ctx, email: string, newRole: Role) {
  requireRole(ctx, "admin");
  const role = z.enum(["owner", "admin", "member"]).parse(newRole);
  if (role === "owner") requireRole(ctx, "owner");
  const e = z.string().trim().toLowerCase().email().parse(email);
  const [u] = await asSystem((sql) => sql.query<{ id: string }>(`SELECT id FROM users WHERE lower(email)=$1`, [e]));
  if (!u) throw new AppError("No Uptime account uses that email. Ask them to sign up, or ask the server operator to create their account.", 404, "not_found");
  await tx(ctx, async (sql) => {
    // locked, so two owners cannot demote each other at the same time and leave none
    const rows = await sql.query<{ user_id: string; role: Role }>(`SELECT user_id, role FROM workspace_members ORDER BY user_id FOR UPDATE`);
    const current = rows.find((m) => m.user_id === u.id)?.role;
    if (current && current !== role) {
      if (current !== "member") requireRole(ctx, "owner");
      if (current === "owner" && rows.filter((m) => m.role === "owner").length === 1) throw new AppError("A workspace needs at least one owner. Make someone else an owner first.", 409, "last_owner");
    }
    await sql.query(
      `INSERT INTO workspace_members(workspace_id, user_id, role) VALUES ($1,$2,$3) ON CONFLICT (workspace_id, user_id) DO UPDATE SET role = EXCLUDED.role`,
      [ctx.workspaceId, u.id, role],
    );
    await audit(sql, ctx.workspaceId, ctx.actor, "member.add", { type: "user", id: u.id }, { role });
  });
}

// ── API tokens (MCP / API) ──────────────────────────────────────────────

export async function createApiToken(ctx: Ctx, name: string) {
  requireRole(ctx, "admin");
  const n = z.string().trim().min(1, "Token name is required").max(60).parse(name);
  const token = `upt_${randomToken(32)}`;
  const row = await tx(ctx, async (sql) => {
    const [r] = await sql.query<{ id: string }>(
      `INSERT INTO api_tokens(workspace_id, created_by, name, token_hash, prefix) VALUES ($1,$2,$3,$4,$5) RETURNING id`,
      [ctx.workspaceId, ctx.actor.id, n, sha256(token), token.slice(0, 10)],
    );
    await audit(sql, ctx.workspaceId, ctx.actor, "api_token.create", { type: "api_token", id: r.id }, { name: n });
    return r;
  });
  return { id: row.id, token }; // shown once
}

export async function listApiTokens(ctx: Ctx) {
  return tx(ctx, (sql) =>
    sql.query<{ id: string; name: string; prefix: string; last_used_at: Date | null; revoked_at: Date | null; created_at: Date }>(
      `SELECT id, name, prefix, last_used_at, revoked_at, created_at FROM api_tokens ORDER BY created_at DESC`,
    ),
  );
}

export async function revokeApiToken(ctx: Ctx, id: string) {
  requireRole(ctx, "admin");
  await tx(ctx, async (sql) => {
    await sql.query(`UPDATE api_tokens SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL`, [id]);
    await audit(sql, ctx.workspaceId, ctx.actor, "api_token.revoke", { type: "api_token", id });
  });
}

/** Bearer token → workspace context. Tokens act with the member role (read + triage, no admin). */
export async function ctxFromApiToken(authHeader: string | null): Promise<Ctx> {
  const token = authHeader?.match(/^Bearer\s+(upt_[A-Za-z0-9_-]{20,})$/)?.[1];
  if (!token) throw unauthorized("Missing or malformed API token");
  const [row] = await asSystem((sql) =>
    sql.query<{ id: string; workspace_id: string }>(
      `UPDATE api_tokens SET last_used_at = now() WHERE token_hash = $1 AND revoked_at IS NULL RETURNING id, workspace_id`,
      [sha256(token)],
    ),
  );
  if (!row) throw unauthorized("Invalid or revoked API token");
  return { workspaceId: row.workspace_id, actor: { type: "token", id: row.id }, role: "member" };
}

export async function auditLog(ctx: Ctx, limit = 100) {
  return tx(ctx, (sql) =>
    sql.query<{ id: string; actor_type: string; actor_id: string | null; action: string; target_type: string | null; target_id: string | null; meta: Record<string, unknown>; created_at: Date }>(
      `SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT $1`,
      [limit],
    ),
  );
}
