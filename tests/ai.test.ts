import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { applyGuards, diagnoseIssue, fixPacket, latestDiagnoses } from "@/lib/ai/diagnose";
import { estimateCost } from "@/lib/ai/pricing";
import { complete, listModels, maxOutputTokens } from "@/lib/ai/providers";
import { redact, redactDeep } from "@/lib/ai/redact";
import { extractJson, runStructured } from "@/lib/ai/run";
import { DiagnosisSchema } from "@/lib/ai/schemas";
import { addProvider, testProvider } from "@/lib/ai/settings";
import { ingest } from "@/lib/ingest";
import { connectIntegration, createIssueOnGithub } from "@/lib/integrations";
import { createMcpServer } from "@/lib/mcp/server";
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

describe("request bodies for current models", () => {
  const req = { system: "s", user: "u", json: true, maxTokens: 16000, timeoutMs: 1000 };
  const capture = (reply: unknown, status = 200) => {
    const bodies: Record<string, unknown>[] = [];
    const f = (async (_u: RequestInfo | URL, init?: RequestInit) => { bodies.push(JSON.parse(String(init!.body))); return Response.json(reply, { status }); }) as typeof fetch;
    return { bodies, f };
  };
  const chat = (content: string, finish_reason = "stop") => ({ choices: [{ finish_reason, message: { content } }], usage: { prompt_tokens: 1, completion_tokens: 1 } });

  it("OpenAI: max_completion_tokens, and neither max_tokens nor temperature", async () => {
    const { bodies, f } = capture(chat("{}"));
    await complete({ kind: "openai", model: "gpt-6.2-sol", apiKey: "k" }, req, f);
    expect(bodies[0]).toEqual({ model: "gpt-6.2-sol", messages: [{ role: "system", content: "s" }, { role: "user", content: "u" }], max_completion_tokens: 16000, response_format: { type: "json_object" } });
  });
  it("OpenAI-compatible servers and Ollama keep max_tokens and a low temperature", async () => {
    for (const kind of ["openai_compatible", "ollama"] as const) {
      const { bodies, f } = capture(chat("{}"));
      await complete({ kind, model: "m", baseUrl: kind === "ollama" ? "http://localhost:11434" : "http://localhost:1234/v1" }, req, f);
      expect(bodies[0]).toMatchObject({ max_tokens: 16000, temperature: 0.1 });
      expect(bodies[0]).not.toHaveProperty("max_completion_tokens");
    }
  });
  it("Anthropic: max_tokens and no sampling parameters", async () => {
    const { bodies, f } = capture({ content: [{ type: "thinking", thinking: "" }, { type: "text", text: "{}" }], stop_reason: "end_turn" });
    expect((await complete({ kind: "anthropic", model: "claude-opus-5-5", apiKey: "k" }, req, f)).text).toBe("{}");
    expect(bodies[0]).toEqual({ model: "claude-opus-5-5", max_tokens: 16000, system: "s", messages: [{ role: "user", content: "u" }] });
  });
  it("Gemini: no temperature, and thinking tokens count as output", async () => {
    const { bodies, f } = capture({ candidates: [{ finishReason: "STOP", content: { parts: [{ text: "hm", thought: true }, { text: "{}" }] } }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 2, thoughtsTokenCount: 30 } });
    expect(await complete({ kind: "gemini", model: "gemini-3-pro", apiKey: "k" }, req, f)).toMatchObject({ text: "{}", outputTokens: 32 });
    expect(bodies[0].generationConfig).toEqual({ maxOutputTokens: 16000, responseMimeType: "application/json" });
  });
  it("leaves room for thinking by default, less on other servers, and lets the operator decide", () => {
    expect(maxOutputTokens({ kind: "openai", model: "m" })).toBe(16000);
    expect(maxOutputTokens({ kind: "ollama", model: "m" })).toBe(4000);
    vi.stubEnv("UPTIME_AI_MAX_TOKENS", "9000");
    expect(maxOutputTokens({ kind: "ollama", model: "m" })).toBe(9000);
    vi.unstubAllEnvs();
  });
  it("asks a model with a lower output limit again with less, but not for other errors", async () => {
    const sent: number[] = [];
    const f = (async (_u: RequestInfo | URL, init?: RequestInit) => {
      const { max_tokens } = JSON.parse(String(init!.body));
      sent.push(max_tokens);
      return max_tokens > 4096
        ? Response.json({ error: { message: `max_tokens: ${max_tokens} > 4096, which is the maximum allowed number of output tokens` } }, { status: 400 })
        : Response.json({ content: [{ type: "text", text: "{}" }] });
    }) as typeof fetch;
    await complete({ kind: "anthropic", model: "old", apiKey: "k" }, req, f);
    expect(sent).toEqual([16000, 4096]);
    const bad = capture({ error: { message: "model not found" } }, 400);
    await expect(complete({ kind: "openai", model: "x", apiKey: "k" }, req, bad.f)).rejects.toThrow("api.openai.com responded 400: model not found");
    expect(bad.bodies).toHaveLength(1);
  });
  it("says clearly that a reply was cut off or declined, and does not ask twice", async () => {
    const cases: Array<[Parameters<typeof complete>[0], unknown, RegExp]> = [
      [{ kind: "openai", model: "m1", apiKey: "k" }, chat("", "length"), /m1 reached its output limit.*UPTIME_AI_MAX_TOKENS/],
      [{ kind: "anthropic", model: "m2", apiKey: "k" }, { content: [], stop_reason: "max_tokens" }, /m2 reached its output limit/],
      [{ kind: "gemini", model: "m3", apiKey: "k" }, { candidates: [{ finishReason: "MAX_TOKENS" }] }, /m3 reached its output limit/],
      [{ kind: "anthropic", model: "m4", apiKey: "k" }, { content: [], stop_reason: "refusal" }, /m4 declined to answer/],
      [{ kind: "openai", model: "m5", apiKey: "k" }, { choices: [{ finish_reason: "stop", message: { content: null, refusal: "no" } }] }, /m5 declined/],
      [{ kind: "gemini", model: "m6", apiKey: "k" }, { promptFeedback: { blockReason: "SAFETY" } }, /m6 declined/],
    ];
    for (const [cfg, reply, message] of cases) {
      const { bodies, f } = capture(reply);
      await expect(runStructured(s.ws.id, cfg, "test", { system: "s", user: "u" }, DiagnosisSchema, f)).rejects.toThrow(message);
      expect(bodies).toHaveLength(1);
    }
  });
  it("prices known models and stays silent about unknown ones", () => {
    expect(estimateCost("anthropic", "claude-opus-5-5", 1e6, 1e6)).toBe(24);
    expect(estimateCost("openai", "gpt-6.2-sol", 1e6, 1e6)).toBe(12);
    expect(estimateCost("openai", "gpt-9", 1e6, 1e6)).toBeNull();
  });
});

describe("redaction in everything that leaves Uptime", () => {
  const SECRETS = ["hunter2secret", "sk-proj-abcdefghijklmnopqrstuvwx", "ghp_abcdefghijklmnopqrstuvwxyz1234", "correct-horse-9", ["glpat", "abcdefghij0123456789"].join("-")]; // joined: secret scanners would flag it
  const dirty = `Error: connect postgres://app:hunter2secret@db.internal:5432/prod failed, https://bot:hunter2secret@git.example.com/x, key sk-proj-abcdefghijklmnopqrstuvwx, ghp_abcdefghijklmnopqrstuvwxyz1234, DB_PASSWORD=correct-horse-9, ${SECRETS[4]}`;
  const clean = (text: string) => SECRETS.filter((x) => text.includes(x));

  it("recognises database URLs, API keys, tokens and passwords", () => {
    expect(clean(redact(dirty))).toEqual([]);
    expect(redact("https://bot:pw1234@git.example.com/x")).toBe("https://[REDACTED:credentials]@git.example.com/x");
    for (const x of ["rediss://:pw1234@h/0", "postgresql+asyncpg://u:pw1234@h/db", "aws_secret_access_key=pw1234", 'PWD: "pw1234"', "https://x.io/cb?sig=pw1234&a=1", '{"password":"pw1234"}']) expect(redact(x)).not.toContain("pw1234");
    expect(redact("https://app.example.com:3000/a?b=1 at src/a.ts:10")).toBe("https://app.example.com:3000/a?b=1 at src/a.ts:10");
    expect(redact(redact(dirty))).toBe(redact(dirty));
  });

  it("fix packet, MCP tools, GitHub issue and model prompt", async () => {
    const t = await setup("Leaks");
    const [{ issueId: id }] = await ingest({ workspaceId: t.ws.id, projectId: t.projectId }, [{
      source: "sentry", kind: "error", externalId: "event:leak", fingerprint: "sentry:leak", title: dirty, message: dirty, culprit: dirty, occurredAt: new Date(),
      url: "https://bot:hunter2secret@sentry.example.com/1", stack: [{ filename: "a.ts", function: "DB_PASSWORD=correct-horse-9", lineno: 1, in_app: true }], payload: { note: dirty },
    }]);
    const packet = await fixPacket(t.ctx, id!);
    expect(clean(packet.markdown + packet.issue.title)).toEqual([]);
    expect(packet.markdown).toContain("[REDACTED:connection_string]");

    const [a, b] = InMemoryTransport.createLinkedPair();
    await createMcpServer(t.ctx).connect(a);
    const mcp = new Client({ name: "t", version: "1" });
    await mcp.connect(b);
    for (const [name, args] of [["get_issue_details", { issue_id: id }], ["get_fix_packet", { issue_id: id }], ["list_open_issues", {}], ["get_project_health", { project_id: t.projectId }]] as const)
      expect([name, clean(JSON.stringify(await mcp.callTool({ name, arguments: args })))]).toEqual([name, []]);

    const sent: string[] = [];
    const gh = stubFetch({
      "/issues": (_u, init) => { sent.push(String(init!.body)); return Response.json({ html_url: "https://github.com/acme/app/issues/1", number: 1 }); },
      "api.github.com/repos/acme/app": () => Response.json({ full_name: "acme/app", private: false, default_branch: "main" }),
    });
    await connectIntegration(t.ctx, t.projectId, "github", { token: "github_pat_" + "y".repeat(30) }, gh);
    await createIssueOnGithub(t.ctx, id!, { title: `[Uptime] ${dirty}`.slice(0, 250), body: `edited by hand: ${dirty}` }, gh);
    expect(sent).toHaveLength(1);
    expect(clean(sent[0])).toEqual([]);

    await addProvider(t.ctx, { kind: "openai", model: "m", api_key: "sk-test-key-123456789" });
    let prompt = "";
    await diagnoseIssue(t.ws.id, id!, "user", stubFetch({ "api.openai.com": (_u, init) => { prompt = String(init!.body); return Response.json({ choices: [{ message: { content: "{}" } }] }); } }));
    expect(prompt).not.toBe("");
    expect(clean(prompt)).toEqual([]);
  });

  it("keeps links to an Uptime on a LAN address usable over MCP", () => {
    expect(redactDeep({ url: "http://192.168.1.5:3000/app/issues/1", message: "from 10.0.0.1" }, /url$/)).toEqual({ url: "http://192.168.1.5:3000/app/issues/1", message: "from [REDACTED:ip]" });
  });
});

describe("opening an issue page", () => {
  it("reuses commits from the saved diagnosis and never calls GitHub; an agent's request may", async () => {
    const t = await setup("No calls");
    const at = new Date(Date.now() - 60e3);
    const [, { issueId: id }] = await ingest({ workspaceId: t.ws.id, projectId: t.projectId }, [
      { source: "vercel", kind: "deployment", externalId: "d", title: "d", occurredAt: new Date(at.getTime() - 60e3), deployment: { externalId: "dpl", status: "ready", environment: "production", commitSha: "abc1234def" } },
      { source: "sentry", kind: "error", externalId: "event:nc", fingerprint: "sentry:nc", title: "Error: nc", occurredAt: at },
    ]);
    const gh = stubFetch({
      "api.github.com/repos/acme/app/commits": () => Response.json([{ sha: "abc1234def5678", html_url: "u", commit: { message: "Suspicious change" } }]),
      "api.github.com/repos/acme/app": () => Response.json({ full_name: "acme/app", private: false, default_branch: "main" }),
    });
    await connectIntegration(t.ctx, t.projectId, "github", { token: "github_pat_" + "y".repeat(30) }, gh);
    const network = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("no network on page load"));
    expect((await fixPacket(t.ctx, id!)).markdown).not.toContain("Suspicious change");
    expect((await fixPacket(t.ctx, id!, gh)).markdown).toContain("Suspicious change");
    await addProvider(t.ctx, { kind: "mock", model: "mock" });
    await diagnoseIssue(t.ws.id, id!, "user", gh);
    expect((await fixPacket(t.ctx, id!)).markdown).toContain("Suspicious change");
    expect(network).not.toHaveBeenCalled();
    network.mockRestore();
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
