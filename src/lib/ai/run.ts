import type { z } from "zod";
import { asSystem } from "../db";
import { ProviderError, type Fetch } from "../integrations/http";
import { estimateCost } from "./pricing";
import { complete, maxOutputTokens, type Completion, type ProviderConfig } from "./providers";

export class AiOutputError extends Error {
  constructor(
    message: string,
    public raw: string,
  ) {
    super(message);
  }
}

/** First balanced {...} block: tolerates prose or ``` fences around JSON from small models. */
export function extractJson(text: string): unknown {
  const s = text.replace(/```(?:json)?/g, "");
  const start = s.indexOf("{");
  if (start < 0) throw new Error("No JSON object in model output");
  let depth = 0;
  let inStr = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (ch === "\\") i++;
      else if (ch === '"') inStr = false;
    } else if (ch === '"') inStr = true;
    else if (ch === "{") depth++;
    else if (ch === "}" && --depth === 0) return JSON.parse(s.slice(start, i + 1));
  }
  throw new Error("Unterminated JSON object in model output");
}

/** Why an unfinished reply cannot be used, in words that say what to do. Asking again would end the same way. */
export function assertFinished(cfg: ProviderConfig, r: Completion) {
  if (r.stop === "length") throw new ProviderError(`${cfg.model} reached its output limit before it finished answering. Raise UPTIME_AI_MAX_TOKENS on the server, or choose a model that thinks less.`, 422);
  if (r.stop === "refused") throw new ProviderError(`${cfg.model} declined to answer (the provider's safety filter). Try again or choose another model.`, 422);
}

export type StructuredResult<T> = { data: T; raw: string; inputTokens: number; outputTokens: number; costUsd: number | null };

/**
 * One controlled model call → zod-validated object. One repair attempt with the validation
 * errors; then AiOutputError (caller stores a failed diagnosis, never a guessed one).
 */
export async function runStructured<S extends z.ZodTypeAny>(
  workspaceId: string,
  cfg: ProviderConfig,
  purpose: string,
  prompt: { system: string; user: string },
  schema: S,
  fetchImpl: Fetch = fetch,
): Promise<StructuredResult<z.infer<S>>> {
  const timeoutMs = Number(process.env.UPTIME_AI_TIMEOUT_MS || 180000);
  let inTok = 0;
  let outTok = 0;
  let user = prompt.user;
  let raw = "";
  let lastErr = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    let r;
    try {
      r = await complete(cfg, { system: prompt.system, user, json: true, maxTokens: maxOutputTokens(cfg), timeoutMs }, fetchImpl);
    } catch (e) {
      await recordUsage(workspaceId, cfg, purpose, null, null, false).catch(() => {});
      throw e; // transport/auth errors: the job runner decides on retry
    }
    inTok += r.inputTokens ?? 0;
    outTok += r.outputTokens ?? 0;
    raw = r.text;
    const parsed = schema.safeParse(extractJsonSafe(raw));
    await recordUsage(workspaceId, cfg, purpose, r.inputTokens, r.outputTokens, parsed.success);
    if (parsed.success) return { data: parsed.data, raw, inputTokens: inTok, outputTokens: outTok, costUsd: estimateCost(cfg.kind, cfg.model, inTok, outTok) };
    assertFinished(cfg, r);
    lastErr = parsed.error.issues.slice(0, 8).map((i) => `${i.path.join(".") || "(root)"}: ${i.message}`).join("; ");
    user = `${prompt.user}\n\nYour previous reply was not valid. Problems: ${lastErr}\nReply again with ONLY the JSON object, fixing those problems.`;
  }
  throw new AiOutputError(`The model did not return valid structured output (${lastErr})`, raw);
}

function extractJsonSafe(raw: string): unknown {
  try {
    return extractJson(raw);
  } catch {
    return null;
  }
}

async function recordUsage(workspaceId: string, cfg: ProviderConfig, purpose: string, input: number | null, output: number | null, ok: boolean) {
  await asSystem((sql) =>
    sql.query(`INSERT INTO ai_usage(workspace_id, provider_kind, model, purpose, input_tokens, output_tokens, cost_usd, ok) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`, [
      workspaceId,
      cfg.kind,
      cfg.model,
      purpose,
      input,
      output,
      estimateCost(cfg.kind, cfg.model, input, output),
      ok,
    ]),
  );
}
