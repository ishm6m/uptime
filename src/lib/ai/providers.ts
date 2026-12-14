import { httpJson, ProviderError, type Fetch } from "../integrations/http";
import { assertProviderUrl } from "../net";

export type ProviderKind = "openai" | "anthropic" | "gemini" | "openai_compatible" | "ollama" | "mock";

export type ProviderConfig = {
  kind: ProviderKind;
  model: string;
  baseUrl?: string | null;
  apiKey?: string | null;
  jsonMode?: boolean;
};

export type CompletionRequest = { system: string; user: string; json: boolean; maxTokens: number; timeoutMs: number };
/** `stop` is set when the model did not finish: it ran out of output tokens, or declined to answer. */
export type Completion = { text: string; inputTokens: number | null; outputTokens: number | null; stop?: "length" | "refused" };

export const PROVIDER_LABELS: Record<ProviderKind, string> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  gemini: "Google Gemini",
  openai_compatible: "OpenAI-compatible (LM Studio, vLLM, OpenRouter…)",
  ollama: "Ollama (local)",
  mock: "Mock model (testing only)",
};

export const DEFAULT_BASE: Partial<Record<ProviderKind, string>> = {
  openai: "https://api.openai.com/v1",
  ollama: "http://localhost:11434",
  openai_compatible: "http://localhost:1234/v1",
};

/**
 * Output limit per call. Current cloud models think before they answer and that counts against the limit,
 * so it must be far above the ~1,500 tokens an answer needs. Only tokens actually used are billed.
 * Other servers often have small context windows, so they get less.
 */
export const maxOutputTokens = (c: ProviderConfig) => Number(process.env.UPTIME_AI_MAX_TOKENS) || (["openai", "anthropic", "gemini"].includes(c.kind) ? 16000 : 4000);

/** The provider's own words for "unfinished" → ours. Anything else is a normal end. */
function stopOf(reason: string | null | undefined): Completion["stop"] {
  if (["length", "max_tokens", "MAX_TOKENS", "model_context_window_exceeded"].includes(reason ?? "")) return "length";
  if (["refusal", "content_filter", "SAFETY", "PROHIBITED_CONTENT", "BLOCKLIST", "SPII", "RECITATION"].includes(reason ?? "")) return "refused";
}

const trim = (u: string) => u.replace(/\/+$/, "");

async function openaiChat(fetchImpl: Fetch, base: string, c: ProviderConfig, r: CompletionRequest): Promise<Completion> {
  const body: Record<string, unknown> = {
    model: c.model,
    messages: [{ role: "system", content: r.system }, { role: "user", content: r.user }],
    // OpenAI: newer models reject `max_tokens` and any non-default temperature. Other servers may only know `max_tokens`.
    ...(c.kind === "openai" ? { max_completion_tokens: r.maxTokens } : { max_tokens: r.maxTokens, temperature: 0.1 }),
  };
  if (r.json && c.jsonMode !== false) body.response_format = { type: "json_object" };
  const res = await httpJson<{ choices: Array<{ finish_reason?: string | null; message: { content: string | null; refusal?: string | null } }>; usage?: { prompt_tokens?: number; completion_tokens?: number } }>(
    fetchImpl,
    `${trim(base)}/chat/completions`,
    { method: "POST", headers: { "content-type": "application/json", ...(c.apiKey ? { authorization: `Bearer ${c.apiKey}` } : {}) }, body: JSON.stringify(body), timeoutMs: r.timeoutMs },
  );
  const choice = res.choices?.[0];
  return { text: choice?.message?.content ?? "", inputTokens: res.usage?.prompt_tokens ?? null, outputTokens: res.usage?.completion_tokens ?? null, stop: choice?.message?.refusal ? "refused" : stopOf(choice?.finish_reason) };
}

/** One completion call. All model access in Uptime goes through here. A model with a lower output limit is retried with less. */
export async function complete(c: ProviderConfig, r: CompletionRequest, fetchImpl: Fetch = fetch): Promise<Completion> {
  try {
    return await call(c, r, fetchImpl);
  } catch (e) {
    const less = [4096, 1800].find((n) => n < r.maxTokens);
    const limit = e instanceof ProviderError && e.status === 400 && /max\w*tokens|maximum context/i.test(e.message) && !/unsupported/i.test(e.message);
    if (!less || !limit) throw e;
    return complete(c, { ...r, maxTokens: less }, fetchImpl);
  }
}

async function call(c: ProviderConfig, r: CompletionRequest, fetchImpl: Fetch): Promise<Completion> {
  await assertProviderUrl(c.baseUrl || (c.kind === "ollama" ? DEFAULT_BASE.ollama : null));
  switch (c.kind) {
    case "openai":
      if (!c.apiKey) throw new ProviderError("OpenAI API key missing", 401);
      return openaiChat(fetchImpl, c.baseUrl || DEFAULT_BASE.openai!, c, r);
    case "openai_compatible":
      if (!c.baseUrl) throw new ProviderError("Base URL missing", 400);
      return openaiChat(fetchImpl, c.baseUrl, c, r);
    case "ollama":
      // Ollama serves the OpenAI wire format under /v1
      return openaiChat(fetchImpl, `${trim(c.baseUrl || DEFAULT_BASE.ollama!)}/v1`, c, r);
    case "anthropic": {
      if (!c.apiKey) throw new ProviderError("Anthropic API key missing", 401);
      const res = await httpJson<{ content: Array<{ type: string; text?: string }>; stop_reason?: string | null; usage?: { input_tokens?: number; output_tokens?: number } }>(
        fetchImpl,
        `${trim(c.baseUrl || "https://api.anthropic.com")}/v1/messages`,
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-api-key": c.apiKey, "anthropic-version": "2023-06-01" },
          // no temperature: current Claude models reject it
          body: JSON.stringify({ model: c.model, max_tokens: r.maxTokens, system: r.system, messages: [{ role: "user", content: r.user }] }),
          timeoutMs: r.timeoutMs,
        },
      );
      return { text: res.content.filter((b) => b.type === "text").map((b) => b.text).join(""), inputTokens: res.usage?.input_tokens ?? null, outputTokens: res.usage?.output_tokens ?? null, stop: stopOf(res.stop_reason) };
    }
    case "gemini": {
      if (!c.apiKey) throw new ProviderError("Gemini API key missing", 401);
      const res = await httpJson<{ candidates?: Array<{ finishReason?: string; content?: { parts?: Array<{ text?: string; thought?: boolean }> } }>; promptFeedback?: { blockReason?: string }; usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; thoughtsTokenCount?: number } }>(
        fetchImpl,
        `${trim(c.baseUrl || "https://generativelanguage.googleapis.com")}/v1beta/models/${encodeURIComponent(c.model)}:generateContent`,
        {
          method: "POST",
          headers: { "content-type": "application/json", "x-goog-api-key": c.apiKey },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: r.system }] },
            contents: [{ role: "user", parts: [{ text: r.user }] }],
            generationConfig: { maxOutputTokens: r.maxTokens, ...(r.json ? { responseMimeType: "application/json" } : {}) },
          }),
          timeoutMs: r.timeoutMs,
        },
      );
      return {
        text: res.candidates?.[0]?.content?.parts?.filter((p) => !p.thought).map((p) => p.text ?? "").join("") ?? "",
        inputTokens: res.usageMetadata?.promptTokenCount ?? null,
        // thinking tokens are billed as output
        outputTokens: res.usageMetadata ? (res.usageMetadata.candidatesTokenCount ?? 0) + (res.usageMetadata.thoughtsTokenCount ?? 0) : null,
        stop: res.promptFeedback?.blockReason ? "refused" : stopOf(res.candidates?.[0]?.finishReason),
      };
    }
    case "mock":
      return mockComplete(r);
  }
}

/** Model discovery: Ollama /api/tags, OpenAI-compatible /models. */
export async function listModels(c: ProviderConfig, fetchImpl: Fetch = fetch): Promise<string[]> {
  await assertProviderUrl(c.baseUrl || (c.kind === "ollama" ? DEFAULT_BASE.ollama : null));
  if (c.kind === "ollama") {
    const res = await httpJson<{ models: Array<{ name: string }> }>(fetchImpl, `${trim(c.baseUrl || DEFAULT_BASE.ollama!)}/api/tags`, { timeoutMs: 5000 });
    return res.models.map((m) => m.name);
  }
  if (c.kind === "openai" || c.kind === "openai_compatible") {
    const res = await httpJson<{ data: Array<{ id: string }> }>(fetchImpl, `${trim(c.baseUrl || DEFAULT_BASE.openai!)}/models`, {
      headers: c.apiKey ? { authorization: `Bearer ${c.apiKey}` } : {},
      timeoutMs: 8000,
    });
    return res.data.map((m) => m.id).sort();
  }
  if (c.kind === "mock") return ["mock-diagnosis-v1"];
  return [];
}

// ── mock ────────────────────────────────────────────────────────────────

/**
 * Deterministic stand-in for tests and demos. It only restates the evidence it was given,
 * cites it, and always reports low confidence. Labelled "Mock model" in the UI.
 */
function mockComplete(r: CompletionRequest): Completion {
  if (!r.user.includes("<evidence>")) return { text: '{"ok": true}', inputTokens: Math.ceil(r.user.length / 4), outputTokens: 4 }; // connection test
  const m = r.user.match(/<evidence>\s*([\s\S]*?)\s*<\/evidence>/);
  let ev: { items?: Array<{ id: string; type: string; data: Record<string, unknown> }>; question?: string } = {};
  try {
    ev = m ? JSON.parse(m[1]) : {};
  } catch {}
  const items = ev.items ?? [];
  const issue = items.find((i) => i.type === "issue");
  const deploy = items.find((i) => i.type === "deployment");
  const ids = items.slice(0, 3).map((i) => i.id);
  if (r.user.includes("TASK: answer_question")) {
    return {
      text: JSON.stringify({
        answer: `Mock model: based on ${items.length} evidence item(s), here is what the stored data shows. Configure a real model for an actual analysis.`,
        facts: items.slice(0, 3).map((i) => ({ statement: `${i.type} ${i.id} is part of the evidence.`, evidence: [i.id] })),
        hypotheses: [],
        next_steps: ["Configure a real AI provider in Settings → AI to get a genuine answer."],
        missing_information: ["This answer was produced by the mock model and contains no reasoning."],
      }),
      inputTokens: Math.ceil(r.user.length / 4),
      outputTokens: 120,
    };
  }
  const title = String(issue?.data.title ?? "Unknown error");
  return {
    text: JSON.stringify({
      summary: `Mock diagnosis: "${title}" was reported ${issue?.data.occurrences ?? "?"} time(s).`,
      plain_english: "This is placeholder text from the mock model. It restates the evidence only and does not analyse the cause.",
      impact: { description: "Not assessed by the mock model.", known_affected: null },
      severity: (issue?.data.severity as string) ?? "medium",
      severity_reason: "Copied from Uptime's deterministic severity.",
      observed_facts: issue ? [{ statement: `The error "${title}" occurred.`, evidence: [issue.id] }] : [],
      hypotheses: deploy ? [{ cause: "The error may be related to a recent deployment.", likelihood: "low", evidence: [deploy.id] }] : [],
      investigation_steps: ["Open the stack trace and inspect the top in-app frame.", "Compare with the most recent deployment's changes."],
      recommended_action: "Configure a real AI provider for a genuine diagnosis.",
      confidence: "low",
      confidence_reason: "Mock model output.",
      missing_information: ["Real model analysis"],
      deployment_related: "unknown",
      cited: ids,
    }),
    inputTokens: Math.ceil(r.user.length / 4),
    outputTokens: 200,
  };
}
