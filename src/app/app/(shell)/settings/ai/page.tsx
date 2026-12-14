import Link from "next/link";
import { AddProviderForm, ProviderControls } from "@/components/settings-forms";
import { ago, Empty, Panel } from "@/components/ui";
import { PROVIDER_LABELS } from "@/lib/ai/providers";
import { envProvider, listProviders, mockAllowed, usageSummary } from "@/lib/ai/settings";
import { requireWorkspace } from "@/lib/session";
import { getWorkspace } from "@/lib/workspaces";

export const metadata = { title: "AI models" };

export default async function AiSettings() {
  const { ctx } = await requireWorkspace();
  const admin = ctx.role !== "member";
  const [providers, usage, ws] = await Promise.all([listProviders(ctx), usageSummary(ctx), getWorkspace(ctx)]);
  const env = envProvider();
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>AI models</h1>
          <p className="sub">Bring your own key or run a local model. Uptime sends a model only redacted evidence for the issue being diagnosed, never your credentials.</p>
        </div>
      </div>
      {!ws.ai_enabled && (
        <div className="notice notice-warn">
          AI is disabled for this workspace. Nothing is sent to any model. <Link className="link" href="/app/settings">Change in workspace settings</Link>.
        </div>
      )}
      <div className="grid-2">
        <div className="stack" style={{ ["--gap" as string]: "20px" }}>
          <Panel title="Configured providers">
            {providers.length ? (
              <div className="list">
                {providers.map((p) => (
                  <div key={p.id} className="item" style={{ ["--cols" as string]: "minmax(0,1fr)" }}>
                    <div style={{ minWidth: 0 }}>
                      <div className="row wrap">
                        <span className="item-title">{PROVIDER_LABELS[p.kind]}</span>
                        {p.is_default && <span className="badge badge-info">Default</span>}
                        {p.kind === "mock" && <span className="badge badge-demo">MOCK</span>}
                        {p.last_test_ok === true && <span className="badge badge-ok">Test passed {ago(p.last_test_at)}</span>}
                        {p.last_test_ok === false && <span className="badge badge-bad">Test failed</span>}
                      </div>
                      <div className="item-meta">
                        <span className="mono">{p.model}</span>
                        {p.base_url && <span className="mono">{p.base_url}</span>}
                        {p.key_hint && <span className="mono">key …{p.key_hint}</span>}
                        {!p.json_mode && <span>plain-text mode</span>}
                      </div>
                      {p.last_error && p.last_test_ok === false && <div className="small" style={{ color: "var(--bad)", marginTop: 4, overflowWrap: "anywhere" }}>{p.last_error}</div>}
                    </div>
                    {admin && <ProviderControls id={p.id} isDefault={p.is_default} model={p.model} />}
                  </div>
                ))}
              </div>
            ) : (
              <Empty title={env ? "Using the server default" : "No model configured"}>
                {env
                  ? `The operator configured ${PROVIDER_LABELS[env.kind]} (${env.model}) through environment variables. Add a provider here to override it for this workspace.`
                  : "Diagnoses and questions are unavailable until you add a provider. Everything else works without AI."}
              </Empty>
            )}
          </Panel>
          <Panel title="Usage, last 30 days" action={<span className="small muted">cost is an estimate from public list prices</span>}>
            {usage.length ? (
              <table className="table">
                <thead>
                  <tr>
                    <th>Model</th>
                    <th>Calls</th>
                    <th>Failed</th>
                    <th>Tokens in / out</th>
                    <th>Est. cost</th>
                  </tr>
                </thead>
                <tbody>
                  {usage.map((u) => (
                    <tr key={u.provider_kind + u.model}>
                      <td className="mono small">{u.provider_kind} · {u.model}</td>
                      <td>{u.calls}</td>
                      <td>{u.failed}</td>
                      <td className="small">{u.input_tokens.toLocaleString()} / {u.output_tokens.toLocaleString()}</td>
                      <td className="small">{u.cost_usd == null ? "unknown" : `$${Number(u.cost_usd).toFixed(4)}`}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <div className="panel-body muted small">No AI calls yet.</div>
            )}
          </Panel>
        </div>
        <div className="stack" style={{ ["--gap" as string]: "20px" }}>
          {admin && (
            <Panel title="Add a provider" pad>
              <AddProviderForm mock={mockAllowed()} />
            </Panel>
          )}
          <Panel title="Running locally with Ollama" pad>
            <div className="stack small muted">
              <p>Install Ollama, pull a model that is good at code and JSON, then add it here. Larger models give better diagnoses; small ones may return low-confidence or invalid output, which Uptime shows as such.</p>
              <pre className="code">ollama pull qwen2.5-coder:7b</pre>
              <p>If Uptime runs in Docker, use <span className="mono">http://host.docker.internal:11434</span> as the base URL.</p>
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}
