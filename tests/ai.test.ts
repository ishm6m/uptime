import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyGuards, diagnoseIssue, fixPacket, latestDiagnoses } from "@/lib/ai/diagnose";
import { complete, listModels } from "@/lib/ai/providers";
import { redact } from "@/lib/ai/redact";
import { extractJson } from "@/lib/ai/run";
import { DiagnosisSchema } from "@/lib/ai/schemas";
import { addProvider, testProvider } from "@/lib/ai/settings";
import { ingest } from "@/lib/ingest";
import { testSentry } from "@/lib/integrations/sentry";
import { updateWorkspace } from "@/lib/workspaces";
import { fakeServer, freshDb, setup, stubFetch } from "./helpers";

const goodDiagnosis = {
  summary: "Checkout requests fail because the session object is undefined.",
  plain_english: "When customers try to pay, the server crashes before charging them.",
  impact: { description: "Checkout requests error.", known_affected: "12,000 users" },
  severity: "high", severity_reason: "Checkout is a core flow.",
  observed_facts: [{ statement: "TypeError in POST /api/checkout", evidence: ["I1"] }, { statement: "Invented fact", evidence: ["Z9"] }],
  hypotheses: [{ cause: "A deploy changed session handling", likelihood: "medium", evidence: ["D1"] }],
  investigation_steps: ["Inspect route.ts line 42"], recommended_action: "Guard against a missing session.",
  confidence: "high", confidence_reason: "Clear stack trace", missing_information: [], deployment_related: "yes",
};

let s: Awaited<ReturnType<typeof setup>>;
let issueId: string;
beforeAll(async () => {
  await freshDb();
  s = await setup();
  const [r] = await ingest({ workspaceId: s.ws.id, projectId: s.projectId }, [{
    source: "sentry", kind: "error", externalId: "event:1", fingerprint: "sentry:1", title: "TypeError: x is undefined",
    message: "TypeError: x is undefined. Contact admin@acme.com with key sk-proj-abcdefghijklmnopqrstuvwx", level: "error", occurredAt: new Date(),
  }]);
  issueId = r.issueId!;
});

describe("structured output handling", () => {
  it("extracts JSON from fenced/prose output", () => {
    expect(extractJson('Sure! ```json\n{"a": {"b": "}"}}\n``` done')).toEqual({ a: { b: "}" } });
    expect(() => extractJson("no json here")).toThrow();
  });
  it("schema rejects incomplete diagnoses", () => {
    expect(DiagnosisSchema.safeParse({ summary: "x" }).success).toBe(false);
    expect(DiagnosisSchema.safeParse(goodDiagnosis).success).toBe(true);
  });
  it("guards: drop unknown citations, demote uncited facts, deny uncorroborated deploy causality, cap confidence", () => {
    const d = applyGuards(DiagnosisSchema.parse(goodDiagnosis), { items: [{ id: "I1", type: "issue", data: {} }, { id: "D1", type: "deployment", data: {} }], deployCorrelated: false, hasStack: false, eventCount: 1, missing: ["Stack trace"] });
    expect(d.observed_facts).toEqual([{ statement: "TypeError in POST /api/checkout", evidence: ["I1"] }]);
    expect(d.hypotheses.map((h) => h.cause)).toContain("Invented fact");
    expect(d.deployment_related).toBe("unknown");
    expect(d.confidence).toBe("medium");
    expect(d.missing_information).toContain("Stack trace");
    expect(d.impact.known_affected).toBeNull();
  });
  it("redacts secrets and personal data", () => {
    const r = redact("user bob@x.io token=abc123456 key sk-proj-abcdefghijklmnopqrstu Bearer eyJabc.def.ghi ghp_abcdefghijklmnopqrstuvwxyz1234 postgres://u:p@db:5432/x 10.0.0.1");
    expect(r).not.toMatch(/bob@x\.io|abc123456|sk-proj|ghp_|postgres:\/\/|10\.0\.0\.1/);
  });
});

describe("provider adapters (wire format)", () => {
  it("speaks Anthropic and Gemini formats", async () => {
    let anthropicBody: Record<string, unknown> = {};
    const f = stubFetch({
      "api.anthropic.com/v1/messages": (_u, init) => {
        anthropicBody = JSON.parse(String(init!.body));
        expect((init!.headers as Record<string, string>)["x-api-key"]).toBe("sk-ant-test");
        return Response.json({ content: [{ type: "text", text: '{"ok":true}' }], usage: { input_tokens: 5, output_tokens: 3 } });
      },
      "generativelanguage.googleapis.com": () => Response.json({ candidates: [{ content: { parts: [{ text: '{"ok":true}' }] } }], usageMetadata: { promptTokenCount: 4, candidatesTokenCount: 2 } }),
    });
    const req = { system: "s", user: "u", json: true, maxTokens: 10, timeoutMs: 1000 };
    expect(await complete({ kind: "anthropic", model: "claude-sonnet-x", apiKey: "sk-ant-test" }, req, f)).toMatchObject({ text: '{"ok":true}', inputTokens: 5 });
    expect(anthropicBody.system).toBe("s");
    expect(await complete({ kind: "gemini", model: "gemini-2.5-flash", apiKey: "g" }, req, f)).toMatchObject({ text: '{"ok":true}', outputTokens: 2 });
  });
});

describe("diagnosis pipeline", () => {
  it("skips honestly when no model is configured", async () => {
    expect((await diagnoseIssue(s.ws.id, issueId, "auto_new")).status).toBe("skipped");
    const [d] = await latestDiagnoses(s.ctx, issueId);
    expect(d.error).toMatch(/No AI model configured/);
  });

  it("stores a failed diagnosis (not a guess) when the model returns invalid output twice", async () => {
    await addProvider(s.ctx, { kind: "openai", model: "gpt-4o-mini", api_key: "sk-test-key-123456789" });
    let calls = 0;
    let sentPrompt = "";
    const f = stubFetch({ "api.openai.com": (_u, init) => { calls++; sentPrompt += String(init!.body); return Response.json({ choices: [{ message: { content: '{"summary": 1}' } }], usage: { prompt_tokens: 100, completion_tokens: 10 } }); } });
    const r = await diagnoseIssue(s.ws.id, issueId, "auto_new", f);
    expect(r.status).toBe("failed");
    expect(calls).toBe(2); // original + one repair attempt
    expect(sentPrompt).not.toContain("admin@acme.com"); // redacted before leaving
    expect(sentPrompt).not.toContain("sk-proj-abcdefghijklmnopqrstuvwx");
  });

  it("retries transport errors via the job runner (throws), but stores auth errors", async () => {
    await expect(diagnoseIssue(s.ws.id, issueId, "auto_new", stubFetch({ "api.openai.com": () => new Response("busy", { status: 503 }) }))).rejects.toThrow(/503/);
    const r = await diagnoseIssue(s.ws.id, issueId, "auto_new", stubFetch({ "api.openai.com": () => new Response("bad key", { status: 401 }) }));
    expect(r.status).toBe("failed");
  });

  it("respects the workspace AI kill-switch", async () => {
    await updateWorkspace(s.ctx, { name: "Acme", ai_enabled: false, observation_minutes: 30 });
    expect((await diagnoseIssue(s.ws.id, issueId, "user", stubFetch({}))).status).toBe("skipped");
    await updateWorkspace(s.ctx, { name: "Acme", ai_enabled: true, observation_minutes: 30 });
  });
});

describe("Journey 5: local AI via Ollama", () => {
  let ollama: Awaited<ReturnType<typeof fakeServer>>;
  const seen: string[] = [];
  beforeAll(async () => {
    ollama = await fakeServer((req, body, res) => {
      seen.push(`${req.method} ${req.url}`);
      res.setHeader("content-type", "application/json");
      if (req.url === "/api/tags") return res.end(JSON.stringify({ models: [{ name: "llama3.1:8b" }, { name: "qwen2.5:7b" }] }));
      if (req.url === "/v1/chat/completions") {
        const b = JSON.parse(body);
        const isTest = b.messages[1].content.includes('{"ok": true}');
        // small local model: wraps JSON in prose
        const content = isTest ? '{"ok": true}' : "Here is the diagnosis:\n```json\n" + JSON.stringify({ ...goodDiagnosis, deployment_related: "no" }) + "\n```";
        return res.end(JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 900, completion_tokens: 300 } }));
      }
      res.statusCode = 404;
      res.end("{}");
    });
    process.env.UPTIME_PRIVATE_PROVIDER_HOSTS = new URL(ollama.url).host; // a random port here, 11434 in real life
  });
  afterAll(async () => {
    delete process.env.UPTIME_PRIVATE_PROVIDER_HOSTS;
    await ollama.close();
  });

  it("discovers models, tests the connection, and produces a validated diagnosis", async () => {
    expect(await listModels({ kind: "ollama", model: "", baseUrl: ollama.url })).toEqual(["llama3.1:8b", "qwen2.5:7b"]);
    const p = await addProvider(s.ctx, { kind: "ollama", base_url: ollama.url, model: "llama3.1:8b", make_default: true });
    expect(await testProvider(s.ctx, p.id)).toMatchObject({ ok: true });
    const r = await diagnoseIssue(s.ws.id, issueId, "user");
    expect(r.status).toBe("ok");
    const [d] = await latestDiagnoses(s.ctx, issueId);
    expect(d).toMatchObject({ status: "ok", provider_kind: "ollama", model: "llama3.1:8b", cost_usd: null });
    expect(d.output!.summary).toMatch(/Checkout/);
    expect(d.evidence!.items[0].id).toBe("I1");
    expect(seen).toContain("POST /v1/chat/completions");
  });

  it("fix packet includes the diagnosis and the report-back instruction", async () => {
    const p = await fixPacket(s.ctx, issueId);
    expect(p.markdown).toContain("# Fix packet: TypeError: x is undefined");
    expect(p.markdown).toContain("report_fix_result");
    expect(p.markdown).not.toContain("admin@acme.com");
    expect(p.diagnosis?.confidence).toBeDefined();
  });
});

describe("provider URL guard (SSRF)", () => {
  const ask = { system: "", user: "", json: true, maxTokens: 1, timeoutMs: 1000 };
  const ok = stubFetch({ "/chat/completions": () => Response.json({ choices: [{ message: { content: "{}" } }] }) });
  it("refuses private addresses, except local model ports and hosts the operator listed", async () => {
    const at = (baseUrl: string) => complete({ kind: "openai_compatible", model: "m", baseUrl }, ask, ok);
    await expect(at("http://169.254.169.254/v1")).rejects.toThrow(/private address/);
    await expect(at("http://127.0.0.1:5432/v1")).rejects.toThrow(/UPTIME_PRIVATE_PROVIDER_HOSTS/);
    await expect(testSentry(ok, { baseUrl: "https://10.0.0.5", org: "o", token: "t" })).rejects.toThrow(/private address/);
    await at("http://127.0.0.1:1234/v1");
    process.env.UPTIME_PRIVATE_PROVIDER_HOSTS = "10.0.0.5:8000";
    await at("http://10.0.0.5:8000/v1");
    await expect(at("http://127.0.0.1:1234/v1")).rejects.toThrow(/private address/);
    process.env.UPTIME_PRIVATE_PROVIDER_HOSTS = "";
    await expect(complete({ kind: "ollama", model: "m" }, ask, ok)).rejects.toThrow(/private address/);
    delete process.env.UPTIME_PRIVATE_PROVIDER_HOSTS;
  });
  it("does not follow redirects", async () => {
    let reached = false;
    const inner = await fakeServer((_r, _b, res) => { reached = true; res.end("{}"); });
    const outer = await fakeServer((_r, _b, res) => { res.statusCode = 307; res.setHeader("location", inner.url); res.end(); });
    process.env.UPTIME_PRIVATE_PROVIDER_HOSTS = new URL(outer.url).host;
    await expect(complete({ kind: "openai_compatible", model: "m", baseUrl: outer.url }, ask)).rejects.toThrow();
    delete process.env.UPTIME_PRIVATE_PROVIDER_HOSTS;
    await Promise.all([inner.close(), outer.close()]);
    expect(reached).toBe(false);
  });
});

describe("mock model", () => {
  it("cannot be added on a production server unless the operator chose it", async () => {
    vi.stubEnv("NODE_ENV", "production");
    await expect(addProvider(s.ctx, { kind: "mock", model: "mock" })).rejects.toThrow(/development only/);
    vi.stubEnv("UPTIME_AI_PROVIDER", "mock");
    await addProvider(s.ctx, { kind: "mock", model: "mock" });
    vi.unstubAllEnvs();
  });
});
