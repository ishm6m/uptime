import { z } from "zod";
import { asSystem } from "../db";
import { audit } from "../audit";
import { decrypt, encrypt, randomToken } from "../crypto";
import { AppError, notFound } from "../errors";
import { redact } from "../ai/redact";
import { ingest, type IngestResult } from "../ingest";
import { enqueue } from "../jobs";
import { hit } from "../ratelimit";
import { requireRole, tx, type Ctx } from "../workspaces";
import { getIssue, setGithubIssueUrl } from "../issues";
import { ProviderError, publicUrl, readText, type Fetch } from "./http";
import { createGithubIssue, testGithub } from "./github";
import { installationFor, installationToken } from "./github-app";
import { normalizeSentry, testSentry, verifySentry } from "./sentry";
import { normalizeVercel, syncVercel, testVercel, verifyVercel } from "./vercel";

export type Kind = "github" | "sentry" | "vercel";
export const KINDS: Kind[] = ["github", "sentry", "vercel"];

export type IntegrationView = {
  id: string;
  project_id: string;
  kind: Kind;
  status: "connected" | "error";
  config: Record<string, string | null>;
  has_api_token: boolean;
  webhook_url: string | null;
  last_event_at: Date | null;
  last_sync_at: Date | null;
  last_error: string | null;
  created_at: Date;
};

const opt = z.string().trim().max(500).optional().nullable().transform((v) => v || null);

const Inputs = {
  github: z.object({ token: z.string().trim().min(20, "Paste a GitHub fine-grained token").optional(), repo: opt }),
  sentry: z.object({
    client_secret: z.string().trim().min(16, "Paste the internal integration's Client Secret"),
    auth_token: opt,
    org_slug: opt,
    project: opt.refine((v) => !v || /^[\w-]+$/.test(v), "Use the project's slug or numeric ID, for example my-app"),
    base_url: opt.refine((v) => !v || /^https:\/\//.test(v), "Sentry URL must use https"),
  }),
  vercel: z.object({ webhook_secret: z.preprocess((v) => (typeof v === "string" && !v.trim() ? null : v), z.string().trim().min(8, "Paste the webhook secret Vercel showed you").nullable().optional()), access_token: opt, vercel_project_id: opt, team_id: opt }),
};

/** Connect (or reconnect) an integration. Validates credentials against the provider when a token is given. */
export async function connectIntegration(ctx: Ctx, projectId: string, kind: Kind, raw: Record<string, unknown>, fetchImpl: Fetch = fetch) {
  requireRole(ctx, "admin");
  if (!KINDS.includes(kind)) throw new AppError("Unknown integration");
  const [project] = await tx(ctx, (sql) => sql.query<{ id: string; repo_full_name: string | null }>(`SELECT id, repo_full_name FROM projects WHERE id=$1`, [projectId]));
  if (!project) throw notFound("Project not found");

  let config: Record<string, string | null> = {};
  let secrets: Record<string, string | null> = {};
  let webhookSecret: string | null = null;
  let detail = "";

  if (kind === "github") {
    const i = Inputs.github.parse(raw);
    const repo = i.repo ?? project.repo_full_name;
    if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) throw new AppError("Set the repository (owner/name) first");
    const installation = i.token ? null : await installationFor(ctx, repo);
    if (!i.token && !installation) throw new AppError(`Connect a GitHub account that can access ${repo} first`);
    const r = await (async () => testGithub(fetchImpl, i.token ?? (await installationToken(fetchImpl, ctx.workspaceId, installation!, repo)), repo))().catch((e) => {
      if (installation) throw new AppError(`GitHub did not give Uptime access to ${repo}. Check the Uptime app's repository access on GitHub, then try again. If the app was deleted there, remove it in workspace settings and connect again. (${e.message})`);
      throw new AppError(e instanceof ProviderError && e.status === 404 ? `Token cannot see ${repo}. Give it access to this repository.` : `GitHub rejected the token: ${e.message}`);
    });
    config = { repo: r.fullName, default_branch: r.defaultBranch, ...(installation && { installation_id: installation }) };
    secrets = i.token ? { token: i.token } : {};
    detail = `Repository ${r.fullName} is readable`;
    await tx(ctx, (sql) => sql.query(`UPDATE projects SET repo_full_name=$2 WHERE id=$1`, [projectId, r.fullName]));
  } else if (kind === "sentry") {
    const i = Inputs.sentry.parse(raw);
    if (i.auth_token && !i.org_slug) throw new AppError("Organization slug is required with an auth token");
    if (i.auth_token) detail = await testSentry(fetchImpl, { baseUrl: i.base_url, org: i.org_slug!, token: i.auth_token, project: i.project }).catch((e) => {
      throw new AppError(`Sentry rejected the auth token: ${e.message}`);
    });
    config = { org_slug: i.org_slug, project: i.project, base_url: i.base_url };
    secrets = { auth_token: i.auth_token };
    webhookSecret = i.client_secret;
  } else {
    const i = Inputs.vercel.parse(raw);
    if (i.access_token && !i.vercel_project_id) throw new AppError("Vercel project ID is required with an access token");
    if (i.access_token) detail = await testVercel(fetchImpl, { token: i.access_token, vercelProjectId: i.vercel_project_id!, teamId: i.team_id }).catch((e) => {
      throw new AppError(`Vercel rejected the token: ${e.message}`);
    });
    config = { vercel_project_id: i.vercel_project_id, team_id: i.team_id };
    secrets = { access_token: i.access_token };
    // Vercel shows its own secret when you create the webhook; we accept it, or generate one for curl/testing.
    webhookSecret = i.webhook_secret ?? randomToken(24);
  }

  const id = await tx(ctx, async (sql) => {
    const [row] = await sql.query<{ id: string }>(
      `INSERT INTO integrations(workspace_id, project_id, kind, config, secrets_enc, webhook_secret_enc, status, last_error)
       VALUES ($1,$2,$3,$4,$5,$6,'connected',NULL)
       ON CONFLICT (project_id, kind) DO UPDATE SET config=EXCLUDED.config, secrets_enc=EXCLUDED.secrets_enc,
         webhook_secret_enc=coalesce(EXCLUDED.webhook_secret_enc, integrations.webhook_secret_enc), status='connected', last_error=NULL
       RETURNING id`,
      [ctx.workspaceId, projectId, kind, JSON.stringify(config), encrypt(JSON.stringify(secrets)), webhookSecret ? encrypt(webhookSecret) : null],
    );
    await audit(sql, ctx.workspaceId, ctx.actor, "integration.connect", { type: "integration", id: row.id }, { kind, project: projectId });
    if (kind === "vercel" && secrets.access_token) await enqueue(sql, { kind: "sync_vercel", workspaceId: ctx.workspaceId, payload: { integrationId: row.id }, dedupeKey: `sync:${row.id}` });
    return row.id;
  });
  return { id, detail, webhookUrl: kind === "github" ? null : `${publicUrl()}/api/webhooks/${kind}/${id}` };
}

export async function listIntegrations(ctx: Ctx, projectId?: string): Promise<IntegrationView[]> {
  const rows = await tx(ctx, (sql) =>
    sql.query<IntegrationView & { secrets_enc: string | null }>(
      `SELECT id, project_id, kind, status, config, secrets_enc, last_event_at, last_sync_at, last_error, created_at
       FROM integrations WHERE ($1::uuid IS NULL OR project_id=$1) ORDER BY kind`,
      [projectId ?? null],
    ),
  );
  return rows.map(({ secrets_enc, ...r }) => {
    let s: Record<string, string | null> = {};
    try {
      if (secrets_enc) s = JSON.parse(decrypt(secrets_enc));
    } catch {
      // UPTIME_ENCRYPTION_KEY changed: this page is where the credentials are entered again, so it must open
      r = { ...r, status: "error", last_error: "The stored credentials cannot be read with the current UPTIME_ENCRYPTION_KEY. Connect again." };
    }
    return { ...r, has_api_token: Boolean(s.token || s.auth_token || s.access_token), webhook_url: r.kind === "github" ? null : `${publicUrl()}/api/webhooks/${r.kind}/${r.id}` };
  });
}

/** Admin-only reveal of the webhook signing secret (needed to paste into Vercel/Sentry or to sign test requests). */
export async function revealWebhookSecret(ctx: Ctx, id: string) {
  requireRole(ctx, "admin");
  const [row] = await tx(ctx, (sql) => sql.query<{ webhook_secret_enc: string | null }>(`SELECT webhook_secret_enc FROM integrations WHERE id=$1`, [id]));
  if (!row?.webhook_secret_enc) throw notFound("No webhook secret");
  await tx(ctx, (sql) => audit(sql, ctx.workspaceId, ctx.actor, "integration.reveal_secret", { type: "integration", id }));
  return decrypt(row.webhook_secret_enc);
}

export async function disconnectIntegration(ctx: Ctx, id: string) {
  requireRole(ctx, "admin");
  await tx(ctx, async (sql) => {
    const [r] = await sql.query<{ kind: string }>(`DELETE FROM integrations WHERE id=$1 RETURNING kind`, [id]);
    if (!r) throw notFound("Integration not found");
    await audit(sql, ctx.workspaceId, ctx.actor, "integration.disconnect", { type: "integration", id }, { kind: r.kind });
  });
}

export async function requestVercelSync(ctx: Ctx, id: string) {
  requireRole(ctx, "admin");
  await tx(ctx, (sql) => enqueue(sql, { kind: "sync_vercel", workspaceId: ctx.workspaceId, payload: { integrationId: id }, dedupeKey: `sync:${id}` }));
}

/** Decrypted credentials for worker/adapters. Never returned to clients. */
export async function integrationSecrets(workspaceId: string, projectId: string, kind: Kind) {
  const [row] = await asSystem((sql) =>
    sql.query<{ id: string; config: Record<string, string | null>; secrets_enc: string | null }>(
      `SELECT id, config, secrets_enc FROM integrations WHERE workspace_id=$1 AND project_id=$2 AND kind=$3`,
      [workspaceId, projectId, kind],
    ),
  );
  if (!row) return null;
  return { id: row.id, config: row.config, secrets: (row.secrets_enc ? JSON.parse(decrypt(row.secrets_enc)) : {}) as Record<string, string | null> };
}

/** GitHub access for a project: the pasted token, or a fresh one-hour token from the GitHub App. */
export async function githubAccess(workspaceId: string, projectId: string, fetchImpl: Fetch = fetch) {
  const gh = await integrationSecrets(workspaceId, projectId, "github");
  const repo = gh?.config.repo;
  if (!gh || !repo) return null;
  const token = gh.secrets.token ?? (gh.config.installation_id ? await installationToken(fetchImpl, workspaceId, gh.config.installation_id, repo) : null);
  return token ? { token, repo } : null;
}

export async function markIntegration(id: string, patch: { error?: string | null; synced?: boolean }) {
  await asSystem((sql) =>
    sql.query(
      `UPDATE integrations SET status = CASE WHEN $2::text IS NULL THEN 'connected' ELSE 'error' END, last_error=$2,
         last_sync_at = CASE WHEN $3 THEN now() ELSE last_sync_at END WHERE id=$1`,
      [id, patch.error ?? null, patch.synced ?? false],
    ),
  );
}

/** Worker: pull Vercel deployments into the pipeline. */
export async function runVercelSync(workspaceId: string, integrationId: string, fetchImpl: Fetch = fetch) {
  const [row] = await asSystem((sql) =>
    sql.query<{ project_id: string }>(`SELECT project_id FROM integrations WHERE id=$1 AND workspace_id=$2 AND kind='vercel'`, [integrationId, workspaceId]),
  );
  if (!row) return 0;
  const i = await integrationSecrets(workspaceId, row.project_id, "vercel");
  if (!i?.secrets.access_token || !i.config.vercel_project_id) return 0;
  try {
    const events = await syncVercel(fetchImpl, { token: i.secrets.access_token, vercelProjectId: i.config.vercel_project_id, teamId: i.config.team_id });
    // oldest first so deployment state transitions apply in order
    const res = await ingest({ workspaceId, projectId: row.project_id }, events.reverse());
    await markIntegration(integrationId, { error: null, synced: true });
    return res.filter((r) => !r.duplicate).length;
  } catch (e) {
    if (e instanceof ProviderError && !e.retryable) await markIntegration(integrationId, { error: e.message });
    throw e;
  }
}

// ── webhooks ────────────────────────────────────────────────────────────

const MAX_BODY = 1024 * 1024;
const json = (status: number, body: unknown) => Response.json(body, { status });

/**
 * POST /api/webhooks/:kind/:integrationId
 * verify (HMAC over raw body) → validate → normalize → ingest. Same 401 for unknown id and bad signature.
 */
export async function handleWebhook(kind: string, integrationId: string, req: Request): Promise<Response> {
  if (kind !== "sentry" && kind !== "vercel") return json(404, { error: "unknown source" });
  if (Number(req.headers.get("content-length") ?? 0) > MAX_BODY) return json(413, { error: "payload too large" });
  const { text: raw, truncated } = await readText(req.body, MAX_BODY);
  if (truncated) return json(413, { error: "payload too large" });

  const valid = z.string().uuid().safeParse(integrationId).success;
  const [integ] = valid
    ? await asSystem((sql) =>
        sql.query<{ id: string; workspace_id: string; project_id: string; config: Record<string, string | null>; webhook_secret_enc: string | null }>(
          `SELECT id, workspace_id, project_id, config, webhook_secret_enc FROM integrations WHERE id=$1 AND kind=$2`,
          [integrationId, kind],
        ),
      )
    : [];
  const secret = integ?.webhook_secret_enc ? decrypt(integ.webhook_secret_enc) : "invalid-secret-placeholder";
  const ok = kind === "sentry" ? verifySentry(raw, req.headers, secret) : verifyVercel(raw, req.headers, secret);
  if (!integ || !ok) return json(401, { error: "invalid signature" });

  if (!(await hit(`webhook:${integ.id}`, 600, 60))) return json(429, { error: "rate limited" });

  let events;
  try {
    const body = JSON.parse(raw);
    events = kind === "sentry" ? normalizeSentry(body, req.headers, { project: integ.config.project }) : normalizeVercel(body, { vercelProjectId: integ.config.vercel_project_id });
  } catch (e) {
    const msg = e instanceof z.ZodError ? `Unexpected ${kind} payload: ${e.issues.slice(0, 3).map((i) => `${i.path.join(".")} ${i.message}`).join("; ")}` : e instanceof AppError ? e.message : `Invalid JSON from ${kind}`;
    await markIntegration(integ.id, { error: msg });
    return json(400, { error: msg });
  }
  if (!events.length) return json(200, { ignored: true });

  const results: IngestResult[] = await ingest({ workspaceId: integ.workspace_id, projectId: integ.project_id }, events);
  await asSystem((sql) => sql.query(`UPDATE integrations SET last_event_at=now(), status='connected', last_error=NULL WHERE id=$1`, [integ.id]));

  // full stack traces come from the Sentry API when a token is configured
  if (kind === "sentry") {
    const created = results.filter((r) => r.issueCreated && r.issueId);
    if (created.length) {
      const s = await integrationSecrets(integ.workspace_id, integ.project_id, "sentry");
      if (s?.secrets.auth_token) {
        await asSystem(async (sql) => {
          for (const r of created) await enqueue(sql, { kind: "fetch_sentry_event", workspaceId: integ.workspace_id, payload: { issueId: r.issueId }, dedupeKey: `sentry-event:${r.issueId}` });
        });
      }
    }
  }
  const dup = results.every((r) => r.duplicate);
  return json(dup ? 200 : 202, { accepted: results.length, duplicate: dup });
}

// ── GitHub issue creation (explicit user action) ───────────────────────

export async function createIssueOnGithub(ctx: Ctx, issueId: string, draft: { title: string; body: string }, fetchImpl: Fetch = fetch) {
  requireRole(ctx, "member");
  const issue = await getIssue(ctx, issueId);
  if (issue.github_issue_url) throw new AppError("A GitHub issue already exists for this issue", 409, "exists");
  const input = z.object({ title: z.string().trim().min(3).max(250), body: z.string().trim().min(1).max(60000) }).parse(draft);
  const d = { title: redact(input.title), body: redact(input.body) }; // the repository can be public, and the draft was editable
  const gh = await githubAccess(ctx.workspaceId, issue.project_id, fetchImpl).catch((e) => {
    throw new AppError(`GitHub did not give Uptime access to the repository. Reconnect GitHub for this project. (${e.message})`);
  });
  if (!gh) throw new AppError("Connect GitHub for this project first");
  const created = await createGithubIssue(fetchImpl, gh.token, gh.repo, d).catch((e) => {
    if (e instanceof ProviderError && (e.status === 403 || e.status === 404))
      throw new AppError("GitHub refused to create the issue. Uptime needs Issues: Read and write permission for this repository.");
    throw new AppError(`GitHub error: ${e.message}`);
  });
  await tx(ctx, async (sql) => {
    await setGithubIssueUrl(sql, issueId, created.url);
    await audit(sql, ctx.workspaceId, ctx.actor, "github.issue_create", { type: "issue", id: issueId }, { url: created.url });
  });
  return created;
}
