import { z } from "zod";
import { asSystem } from "../db";
import { audit } from "../audit";
import { decrypt, encrypt, hint } from "../crypto";
import { AppError, notFound } from "../errors";
import { requireRole, tx, type Ctx } from "../workspaces";
import { complete, listModels, maxOutputTokens, type ProviderConfig, type ProviderKind } from "./providers";
import type { Fetch } from "../integrations/http";
import { assertFinished } from "./run";

export type ProviderRow = {
  id: string;
  kind: ProviderKind;
  label: string;
  base_url: string | null;
  model: string;
  key_hint: string | null;
  is_default: boolean;
  json_mode: boolean;
  last_test_ok: boolean | null;
  last_test_at: Date | null;
  last_error: string | null;
  created_at: Date;
};

const KINDS = ["openai", "anthropic", "gemini", "openai_compatible", "ollama", "mock"] as const;
const NEEDS_KEY: ProviderKind[] = ["openai", "anthropic", "gemini"];

export const ProviderInput = z
  .object({
    kind: z.enum(KINDS),
    label: z.string().trim().max(60).optional(),
    base_url: z.string().trim().max(300).optional().nullable().transform((v) => v || null)
      .refine((v) => v === null || /^https?:\/\/[^\s]+$/.test(v), "Base URL must start with http:// or https://"),
    model: z.string().trim().min(1, "Choose a model").max(120),
    api_key: z.string().trim().max(500).optional().nullable().transform((v) => v || null),
    json_mode: z.boolean().default(true),
    make_default: z.boolean().default(false),
  })
  .refine((p) => !NEEDS_KEY.includes(p.kind) || p.api_key, { message: "This provider needs an API key", path: ["api_key"] })
  .refine((p) => p.kind !== "openai_compatible" || p.base_url, { message: "OpenAI-compatible providers need a base URL", path: ["base_url"] });

export async function listProviders(ctx: Ctx): Promise<ProviderRow[]> {
  return tx(ctx, (sql) =>
    sql.query<ProviderRow>(
      `SELECT id, kind, label, base_url, model, key_hint, is_default, json_mode, last_test_ok, last_test_at, last_error, created_at
       FROM ai_providers ORDER BY is_default DESC, created_at`,
    ),
  );
}

export async function addProvider(ctx: Ctx, input: z.input<typeof ProviderInput>) {
  requireRole(ctx, "admin");
  const p = ProviderInput.parse(input);
  if (p.kind === "mock" && !mockAllowed()) throw new AppError("The mock model is for development only");
  return tx(ctx, async (sql) => {
    const [{ n }] = await sql.query<{ n: number }>(`SELECT count(*)::int AS n FROM ai_providers`);
    const makeDefault = p.make_default || n === 0;
    if (makeDefault) await sql.query(`UPDATE ai_providers SET is_default=false WHERE is_default`);
    const [row] = await sql.query<{ id: string }>(
      `INSERT INTO ai_providers(workspace_id, kind, label, base_url, model, api_key_enc, key_hint, is_default, json_mode)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
      [ctx.workspaceId, p.kind, p.label || p.kind, p.base_url, p.model, p.api_key ? encrypt(p.api_key) : null, p.api_key ? hint(p.api_key) : null, makeDefault, p.json_mode],
    );
    await audit(sql, ctx.workspaceId, ctx.actor, "ai_provider.add", { type: "ai_provider", id: row.id }, { kind: p.kind, model: p.model });
    return row;
  });
}

export async function updateProviderModel(ctx: Ctx, id: string, model: string) {
  requireRole(ctx, "admin");
  const m = z.string().trim().min(1).max(120).parse(model);
  await tx(ctx, async (sql) => {
    await sql.query(`UPDATE ai_providers SET model=$2, last_test_ok=NULL WHERE id=$1`, [id, m]);
    await audit(sql, ctx.workspaceId, ctx.actor, "ai_provider.model", { type: "ai_provider", id }, { model: m });
  });
}

export async function setDefaultProvider(ctx: Ctx, id: string) {
  requireRole(ctx, "admin");
  await tx(ctx, async (sql) => {
    await sql.query(`UPDATE ai_providers SET is_default=false WHERE is_default`);
    const r = await sql.query(`UPDATE ai_providers SET is_default=true WHERE id=$1 RETURNING id`, [id]);
    if (!r.length) throw notFound("Provider not found");
    await audit(sql, ctx.workspaceId, ctx.actor, "ai_provider.default", { type: "ai_provider", id });
  });
}

export async function removeProvider(ctx: Ctx, id: string) {
  requireRole(ctx, "admin");
  await tx(ctx, async (sql) => {
    await sql.query(`DELETE FROM ai_providers WHERE id=$1`, [id]);
    await audit(sql, ctx.workspaceId, ctx.actor, "ai_provider.remove", { type: "ai_provider", id });
  });
}

const toConfig = (r: { kind: ProviderKind; model: string; base_url: string | null; api_key_enc: string | null; json_mode: boolean }): ProviderConfig => ({
  kind: r.kind,
  model: r.model,
  baseUrl: r.base_url,
  apiKey: r.api_key_enc ? decrypt(r.api_key_enc) : null,
  jsonMode: r.json_mode,
});

/** Placeholder output would mislead people on a real server, so there the operator has to choose it. */
export const mockAllowed = () => process.env.NODE_ENV !== "production" || process.env.UPTIME_AI_PROVIDER === "mock";

/** Instance-wide default from env (self-hosters). */
export function envProvider(): ProviderConfig | null {
  const kind = process.env.UPTIME_AI_PROVIDER as ProviderKind | undefined;
  const model = process.env.UPTIME_AI_MODEL;
  if (!kind || !model || !KINDS.includes(kind)) return null;
  return { kind, model, baseUrl: process.env.UPTIME_AI_BASE_URL || null, apiKey: process.env.UPTIME_AI_API_KEY || null };
}

/** Workspace default → env default → null. Decrypts the key server-side only. */
export async function resolveProvider(workspaceId: string, providerId?: string): Promise<(ProviderConfig & { id: string | null }) | null> {
  const [row] = await asSystem((sql) =>
    sql.query<{ id: string; kind: ProviderKind; model: string; base_url: string | null; api_key_enc: string | null; json_mode: boolean }>(
      `SELECT id, kind, model, base_url, api_key_enc, json_mode FROM ai_providers
       WHERE workspace_id=$1 AND ($2::uuid IS NULL AND is_default OR id=$2) LIMIT 1`,
      [workspaceId, providerId ?? null],
    ),
  );
  if (row) return { ...toConfig(row), id: row.id };
  const e = envProvider();
  return e ? { ...e, id: null } : null;
}

export async function testProvider(ctx: Ctx, id: string, fetchImpl: Fetch = fetch) {
  requireRole(ctx, "admin");
  const cfg = await resolveProvider(ctx.workspaceId, id);
  if (!cfg) throw notFound("Provider not found");
  const started = Date.now();
  let ok = false;
  let error: string | null = null;
  try {
    const r = await complete(cfg, { system: "Reply with JSON only.", user: 'Return exactly {"ok": true}', json: true, maxTokens: Math.min(4096, maxOutputTokens(cfg)), timeoutMs: 60000 }, fetchImpl);
    ok = /"ok"\s*:\s*true/.test(r.text);
    if (!ok) assertFinished(cfg, r);
    if (!ok) error = `Model replied but not with the expected JSON: ${r.text.slice(0, 120)}`;
  } catch (e) {
    error = e instanceof Error ? e.message : String(e);
  }
  await tx(ctx, (sql) => sql.query(`UPDATE ai_providers SET last_test_ok=$2, last_test_at=now(), last_error=$3 WHERE id=$1`, [id, ok, error]));
  return { ok, error, latencyMs: Date.now() - started };
}

/** Discover models for a not-yet-saved config (Ollama tags, /models). */
export async function discoverModels(ctx: Ctx, input: { kind: ProviderKind; base_url?: string | null; api_key?: string | null }, fetchImpl: Fetch = fetch) {
  requireRole(ctx, "admin");
  if (!KINDS.includes(input.kind)) throw new AppError("Unknown provider");
  try {
    return await listModels({ kind: input.kind, model: "", baseUrl: input.base_url || null, apiKey: input.api_key || null }, fetchImpl);
  } catch (e) {
    throw new AppError(`Could not list models: ${e instanceof Error ? e.message : e}`);
  }
}

export async function usageSummary(ctx: Ctx) {
  return tx(ctx, (sql) =>
    sql.query<{ provider_kind: string; model: string; calls: number; failed: number; input_tokens: number; output_tokens: number; cost_usd: number | null }>(
      `SELECT provider_kind, model, count(*)::int AS calls, count(*) FILTER (WHERE NOT ok)::int AS failed,
         coalesce(sum(input_tokens),0)::int AS input_tokens, coalesce(sum(output_tokens),0)::int AS output_tokens, sum(cost_usd) AS cost_usd
       FROM ai_usage WHERE created_at > now() - interval '30 days' GROUP BY provider_kind, model ORDER BY calls DESC`,
    ),
  );
}
