import { z } from "zod";
import { audit } from "./audit";
import { notFound } from "./errors";
import { requireRole, tx, type Ctx } from "./workspaces";
import type { Sql } from "./db";

export type Health = "healthy" | "degraded" | "critical" | "unknown" | "not_configured";

export const ProjectInput = z.object({
  name: z.string().trim().min(1, "Project name is required").max(80),
  production_url: z
    .string()
    .trim()
    .max(500)
    .optional()
    .nullable()
    .transform((v) => v || null)
    .refine((v) => v === null || /^https?:\/\/[^\s]+$/i.test(v), "Production URL must start with http:// or https://"),
  repo_full_name: z
    .string()
    .trim()
    .max(200)
    .optional()
    .nullable()
    .transform((v) => v?.replace(/^https:\/\/github\.com\//, "").replace(/\.git$/, "") || null)
    .refine((v) => v === null || /^[\w.-]+\/[\w.-]+$/.test(v), "Repository must look like owner/name"),
});

export type Project = {
  id: string;
  name: string;
  production_url: string | null;
  repo_full_name: string | null;
  is_demo: boolean;
  created_at: Date;
};

export type ProjectSummary = Project & {
  health: Health;
  health_reason: string;
  open_issues: number;
  critical_issues: number;
  integrations: string[];
  checks: number;
  checks_failing: number;
  last_deploy: { status: string; created_at: Date; commit_sha: string | null } | null;
  last_event_at: Date | null;
};

export async function createProject(ctx: Ctx, input: z.input<typeof ProjectInput>) {
  requireRole(ctx, "admin");
  const p = ProjectInput.parse(input);
  return tx(ctx, async (sql) => {
    const [row] = await sql.query<{ id: string }>(
      `INSERT INTO projects(workspace_id, name, production_url, repo_full_name) VALUES ($1,$2,$3,$4) RETURNING id`,
      [ctx.workspaceId, p.name, p.production_url, p.repo_full_name],
    );
    await audit(sql, ctx.workspaceId, ctx.actor, "project.create", { type: "project", id: row.id }, { name: p.name });
    return row;
  });
}

export async function updateProject(ctx: Ctx, id: string, input: z.input<typeof ProjectInput>) {
  requireRole(ctx, "admin");
  const p = ProjectInput.parse(input);
  await tx(ctx, async (sql) => {
    await sql.query(`UPDATE projects SET name=$2, production_url=$3, repo_full_name=$4 WHERE id=$1`, [id, p.name, p.production_url, p.repo_full_name]);
    await audit(sql, ctx.workspaceId, ctx.actor, "project.update", { type: "project", id });
  });
}

export async function deleteProject(ctx: Ctx, id: string) {
  requireRole(ctx, "admin");
  await tx(ctx, async (sql) => {
    const [p] = await sql.query<{ name: string }>(`DELETE FROM projects WHERE id=$1 RETURNING name`, [id]);
    if (!p) throw notFound("Project not found");
    await audit(sql, ctx.workspaceId, ctx.actor, "project.delete", { type: "project", id }, { name: p.name });
  });
}

export async function getProject(ctx: Ctx, id: string): Promise<ProjectSummary> {
  if (!z.string().uuid().safeParse(id).success) throw notFound("Project not found");
  const [p] = await tx(ctx, (sql) => summaries(sql, id));
  if (!p) throw notFound("Project not found");
  return p;
}

export async function listProjects(ctx: Ctx): Promise<ProjectSummary[]> {
  return tx(ctx, (sql) => summaries(sql, null));
}

/** Health is derived only from stored signals. No signal → unknown / not_configured, never "healthy". */
export function deriveHealth(s: {
  integrations: string[]; checks: number; checks_with_results: number; checks_failing: number;
  critical_issues: number; open_issues: number; last_deploy: { status: string } | null; last_event_at: Date | null;
}): { health: Health; reason: string } {
  const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;
  if (!s.integrations.length && !s.checks && !s.last_event_at && !s.open_issues) return { health: "not_configured", reason: "No integrations or uptime checks yet" };
  if (s.checks_failing > 0) return { health: "critical", reason: `${plural(s.checks_failing, "uptime check")} failing` };
  if (s.critical_issues > 0) return { health: "critical", reason: `${plural(s.critical_issues, "critical issue")} open` };
  if (s.last_deploy?.status === "error") return { health: "degraded", reason: "Latest production deployment failed" };
  if (s.open_issues > 0) return { health: "degraded", reason: `${plural(s.open_issues, "open issue")}` };
  if (!s.checks_with_results && !s.last_event_at) return { health: "unknown", reason: "Waiting for the first check result or event" };
  return { health: "healthy", reason: s.checks_with_results ? "Checks passing, no open issues" : "No open issues" };
}

async function summaries(sql: Sql, id: string | null): Promise<ProjectSummary[]> {
  const rows = await sql.query<Omit<ProjectSummary, "health" | "health_reason"> & { checks_with_results: number }>(
    `SELECT p.*,
       (SELECT count(*)::int FROM issues i WHERE i.project_id=p.id AND i.status IN ('new','open','investigating','fix_in_progress','reopened')) AS open_issues,
       (SELECT count(*)::int FROM issues i WHERE i.project_id=p.id AND i.severity='critical' AND i.status IN ('new','open','investigating','fix_in_progress','reopened')) AS critical_issues,
       coalesce((SELECT array_agg(kind ORDER BY kind) FROM integrations g WHERE g.project_id=p.id), '{}') AS integrations,
       (SELECT count(*)::int FROM checks c WHERE c.project_id=p.id AND c.enabled) AS checks,
       (SELECT count(*)::int FROM checks c WHERE c.project_id=p.id AND c.enabled AND c.last_ok IS NOT NULL) AS checks_with_results,
       (SELECT count(*)::int FROM checks c WHERE c.project_id=p.id AND c.enabled AND c.last_ok = false) AS checks_failing,
       (SELECT json_build_object('status', d.status, 'created_at', d.created_at, 'commit_sha', d.commit_sha) FROM deployments d
          WHERE d.project_id=p.id AND d.environment='production' ORDER BY d.created_at DESC LIMIT 1) AS last_deploy,
       (SELECT max(occurred_at) FROM events e WHERE e.project_id=p.id) AS last_event_at
     FROM projects p WHERE ($1::uuid IS NULL OR p.id=$1) ORDER BY p.created_at`,
    [id],
  );
  return rows.map((r) => {
    const h = deriveHealth({ ...r, integrations: r.integrations ?? [] });
    return { ...r, integrations: r.integrations ?? [], health: h.health, health_reason: h.reason };
  });
}

export async function projectDeployments(ctx: Ctx, projectId: string, limit = 50) {
  return tx(ctx, (sql) =>
    sql.query<{ id: string; source: string; external_id: string; status: string; commit_sha: string | null; commit_message: string | null; branch: string | null; author: string | null; environment: string; url: string | null; created_at: Date; ready_at: Date | null; is_demo: boolean; new_issues: number }>(
      `SELECT d.*, (SELECT count(*)::int FROM issues i WHERE i.first_deployment_id = d.id) AS new_issues
       FROM deployments d WHERE d.project_id=$1 ORDER BY d.created_at DESC LIMIT $2`,
      [projectId, Math.min(limit, 200)],
    ),
  );
}

export async function activity(ctx: Ctx, projectId: string | null, limit = 50) {
  return tx(ctx, (sql) =>
    sql.query<{ id: string; project_id: string; project_name: string; issue_id: string | null; kind: string; source: string; title: string; message: string | null; occurred_at: Date; is_demo: boolean }>(
      `SELECT e.id, e.project_id, p.name AS project_name, e.issue_id, e.kind, e.source, e.title, e.message, e.occurred_at, e.is_demo
       FROM events e JOIN projects p ON p.id=e.project_id
       WHERE ($1::uuid IS NULL OR e.project_id=$1) ORDER BY e.occurred_at DESC LIMIT $2`,
      [projectId, Math.min(limit, 200)],
    ),
  );
}

export async function recentDeployments(ctx: Ctx, limit = 8) {
  return tx(ctx, (sql) =>
    sql.query<{ id: string; project_id: string; project_name: string; status: string; commit_sha: string | null; commit_message: string | null; branch: string | null; environment: string; created_at: Date; is_demo: boolean; new_issues: number }>(
      `SELECT d.id, d.project_id, p.name AS project_name, d.status, d.commit_sha, d.commit_message, d.branch, d.environment, d.created_at, d.is_demo,
         (SELECT count(*)::int FROM issues i WHERE i.first_deployment_id = d.id) AS new_issues
       FROM deployments d JOIN projects p ON p.id = d.project_id ORDER BY d.created_at DESC LIMIT $1`,
      [limit],
    ),
  );
}

export async function recentlyResolved(ctx: Ctx, days = 7) {
  return tx(ctx, (sql) =>
    sql.query<{ id: string; title: string; project_name: string; resolution: string; resolved_at: Date; is_demo: boolean }>(
      `SELECT i.id, i.title, p.name AS project_name, i.resolution, i.resolved_at, i.is_demo FROM issues i JOIN projects p ON p.id=i.project_id
       WHERE i.status='resolved' AND i.resolved_at > now() - make_interval(days => $1) ORDER BY i.resolved_at DESC LIMIT 10`,
      [days],
    ),
  );
}
