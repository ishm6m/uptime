import { CodeBlock } from "@/components/client";
import { GithubNotice, ProjectGithub } from "@/components/github-connect";
import { AddCheckForm, CheckControls, ConnectForm, IntegrationControls } from "@/components/integration-forms";
import { ago, Empty, Panel } from "@/components/ui";
import { listChecks } from "@/lib/checks";
import { listIntegrations, type IntegrationView } from "@/lib/integrations";
import { githubPicker, type GithubPicker } from "@/lib/integrations/github-app";
import { getProject } from "@/lib/projects";
import { requireWorkspaceOf } from "@/lib/session";

const SETUP: Record<"github" | "sentry" | "vercel", { title: string; why: string; steps: string[] }> = {
  github: {
    title: "GitHub",
    why: "Reads recent commits so diagnoses can point at real changes. Optional: create GitHub issues from Uptime issues, only when you click Create.",
    steps: [
      "GitHub → Settings → Developer settings → Fine-grained tokens → Generate new token.",
      "Repository access: Only select repositories → this repository.",
      "Permissions: Contents: Read-only, Metadata: Read-only. Optionally Issues: Read and write.",
      "Paste the token below. Uptime checks it can read the repository before saving it (encrypted).",
    ],
  },
  sentry: {
    title: "Sentry",
    why: "Receives new and changed Sentry issues by signed webhook. Uptime groups them, links them to deploys and diagnoses them.",
    steps: [
      "Sentry → Settings → Developer Settings → Custom Integrations → Create New Integration → Internal Integration.",
      "Permissions: Issue & Event: Read. Enable the 'issue' webhook. Enable 'error' too if your Sentry plan has it (Business or Enterprise): it reports every occurrence.",
      "Copy the Client Secret and the token into the form below and connect. The token is optional, but without it or the 'error' webhook Uptime cannot confirm that an error stopped, and verification ends as 'not enough evidence'.",
      "Paste the webhook URL Uptime shows into the integration's Webhook URL field and save.",
    ],
  },
  vercel: {
    title: "Vercel",
    why: "Receives deployment events by signed webhook so Uptime can tell whether an issue started after a deploy, and verify fixes after the next deploy.",
    steps: [
      "Vercel webhooks need a Pro or Enterprise plan. On the free plan, skip the webhook steps: enter an access token and the project ID, connect, and click Sync deployments after each deploy.",
      "Connect here first (secret empty) to get the webhook URL.",
      "Vercel → Team Settings → Webhooks → Create: events deployment.created, deployment.succeeded, deployment.error, deployment.canceled, deployment.promoted; your project; the URL below.",
      "Vercel shows the signing secret once: paste it into the Webhook secret field and save again.",
      "Optional with the webhook: an access token and the project ID load recent deployments.",
    ],
  },
};

export default async function Integrations({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ github?: string }> }) {
  const { id } = await params;
  const { ctx } = await requireWorkspaceOf("projects", id);
  const [p, integrations, checks, picker] = await Promise.all([getProject(ctx, id), listIntegrations(ctx, id), listChecks(ctx, id), githubPicker(ctx)]);
  const admin = ctx.role !== "member";

  return (
    <div className="stack" style={{ ["--gap" as string]: "20px" }}>
      {p.is_demo && <div className="notice notice-warn">This is the demo project. Its data is sample data; connect integrations on a real project instead.</div>}
      <GithubNotice result={(await searchParams).github} />
      {(["github", "sentry", "vercel"] as const).map((k) => (
        <IntegrationCard key={k} kind={k} projectId={id} admin={admin} g={integrations.find((x) => x.kind === k)} repo={p.repo_full_name} picker={picker} />
      ))}

      <section id="checks">
        <Panel title="Uptime checks" action={<span className="small muted">2 consecutive failures open an issue</span>}>
          {checks.length ? (
            <div className="list">
              {checks.map((c) => (
                <div key={c.id} className="item" style={{ ["--cols" as string]: "minmax(0,1fr) auto" }}>
                  <div style={{ minWidth: 0 }}>
                    <div className="row">
                      <span className="item-title truncate">{c.url}</span>
                      <span className={`badge ${!c.enabled ? "badge-outline" : c.last_ok === false ? "badge-bad" : c.last_ok ? "badge-ok" : "badge-outline"}`}>
                        {!c.enabled ? "Paused" : c.last_ok === null ? "Not run" : c.last_ok ? "Passing" : `Failing ×${c.consecutive_failures}`}
                      </span>
                    </div>
                    <div className="item-meta">
                      <span>every {c.interval_seconds >= 3600 ? `${c.interval_seconds / 3600} h` : `${c.interval_seconds / 60} min`}</span>
                      <span>expects {c.expected_status}</span>
                      {c.results[0] && (
                        <span>
                          last: {c.results[0].ok ? "OK" : c.results[0].error ?? "failed"} {c.results[0].latency_ms != null && `· ${c.results[0].latency_ms} ms`} · {ago(c.results[0].created_at)}
                        </span>
                      )}
                    </div>
                    {c.results.length > 0 && (
                      <div className="spark" style={{ marginTop: 8 }} aria-label="Recent results">
                        {[...c.results].reverse().map((r, i) => (
                          <span key={i} data-bad={!r.ok || undefined} style={{ height: `${r.ok ? Math.max(25, Math.min(100, ((r.latency_ms ?? 0) / 1500) * 100)) : 100}%` }} title={`${r.ok ? "OK" : "FAIL"} ${r.status_code ?? ""} ${r.latency_ms ?? ""} ms`} />
                        ))}
                      </div>
                    )}
                  </div>
                  {admin && <CheckControls projectId={id} id={c.id} enabled={c.enabled} />}
                </div>
              ))}
            </div>
          ) : (
            <Empty title="No checks">Add an HTTP check on your production URL or a health endpoint.</Empty>
          )}
          {admin && (
            <div className="panel-body" style={{ borderTop: "1px solid var(--line)" }}>
              <AddCheckForm projectId={id} defaultUrl={checks.length ? null : p.production_url} />
              <p className="hint" style={{ marginTop: 10 }}>Checks run from the Uptime server. Private and loopback addresses are blocked unless the operator sets UPTIME_ALLOW_PRIVATE_CHECKS=true.</p>
            </div>
          )}
        </Panel>
      </section>
    </div>
  );
}

function IntegrationCard({ kind, projectId, admin, g, repo, picker }: { kind: "github" | "sentry" | "vercel"; projectId: string; admin: boolean; g?: IntegrationView; repo: string | null; picker: GithubPicker }) {
  const s = SETUP[kind];
  return (
    <section id={kind} className="panel">
      <div className="panel-head">
        <h2 className="row">
          {s.title}
          {g ? <span className={`badge ${g.status === "connected" ? "badge-ok" : "badge-bad"}`}>{g.status === "connected" ? "Connected" : "Error"}</span> : <span className="badge badge-outline">Not connected</span>}
        </h2>
        {g && admin && <IntegrationControls projectId={projectId} id={g.id} kind={kind} hasToken={g.has_api_token} />}
      </div>
      <div className="panel-body stack">
        <p className="muted">{s.why}</p>
        {g && (
          <dl className="kv">
            {Object.entries(g.config)
              .filter(([k, v]) => v && k !== "installation_id")
              .map(([k, v]) => (
                <div key={k} style={{ display: "contents" }}>
                  <dt>{k.replaceAll("_", " ")}</dt>
                  <dd className="mono small">{v}</dd>
                </div>
              ))}
            <dt>{g.config.installation_id ? "Access" : "API token"}</dt>
            <dd>{g.config.installation_id ? "GitHub App, one-hour tokens" : g.has_api_token ? "stored (encrypted)" : "none"}</dd>
            {kind !== "github" && (
              <>
                <dt>Last event</dt>
                <dd>{g.last_event_at ? ago(g.last_event_at) : "none received yet"}</dd>
              </>
            )}
            {g.last_sync_at && (
              <>
                <dt>Last sync</dt>
                <dd>{ago(g.last_sync_at)}</dd>
              </>
            )}
          </dl>
        )}
        {g && kind === "sentry" && !g.config.project && (
          <div className="notice notice-warn">No Sentry project is set. This integration receives the errors of every project in the Sentry organization, and all of them appear here.</div>
        )}
        {g && kind === "sentry" && !g.has_api_token && (
          <div className="notice notice-warn">No auth token. Uptime cannot ask Sentry whether an error came back, so fixes can only be verified for errors that Sentry sends through the &apos;error&apos; webhook.</div>
        )}
        {g?.last_error && <div className="notice notice-bad">Last error: {g.last_error}</div>}
        {g?.webhook_url && (
          <div className="field">
            <span className="label">Webhook URL</span>
            <CodeBlock code={g.webhook_url} />
          </div>
        )}
        {admin && kind === "github" &&
          (g ? (
            <details>
              <summary className="small muted" style={{ cursor: "pointer" }}>
                Change repository
              </summary>
              <div style={{ marginTop: 14 }}>
                <ProjectGithub projectId={projectId} picker={picker} repo={repo} connected />
              </div>
            </details>
          ) : (
            <ProjectGithub projectId={projectId} picker={picker} repo={repo} connected={false} />
          ))}
        {admin ? (
          <details open={kind !== "github" && !g}>
            <summary className="small muted" style={{ cursor: "pointer" }}>
              {kind === "github" ? "Use an access token instead" : g ? "Update credentials" : "Set up"}
            </summary>
            <div className="grid-even" style={{ marginTop: 14 }}>
              <ol className="small muted" style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 6 }}>
                {s.steps.map((x) => (
                  <li key={x}>{x}</li>
                ))}
              </ol>
              <ConnectForm projectId={projectId} kind={kind} connected={Boolean(g)} defaultRepo={repo} />
            </div>
          </details>
        ) : (
          !g && <p className="small muted">Ask a workspace admin to connect {s.title}.</p>
        )}
      </div>
    </section>
  );
}
