import Link from "next/link";
import { AskBox } from "@/components/ask";
import { ago, ArrowLink, DeployStatus, Empty, IssueStatus, Panel, Severity } from "@/components/ui";
import { resolveProvider } from "@/lib/ai/settings";
import { listChecks } from "@/lib/checks";
import { listIntegrations } from "@/lib/integrations";
import { listIssues } from "@/lib/issues";
import { getProject, projectDeployments } from "@/lib/projects";
import { requireWorkspaceOf } from "@/lib/session";
import { getWorkspace } from "@/lib/workspaces";
import { tx } from "@/lib/workspaces";

export default async function ProjectOverview({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx } = await requireWorkspaceOf("projects", id);
  const p = await getProject(ctx, id);
  const [issues, deploys, integrations, checks, ws, resolved] = await Promise.all([
    listIssues(ctx, { projectId: id, limit: 6 }),
    projectDeployments(ctx, id, 5),
    listIntegrations(ctx, id),
    listChecks(ctx, id),
    getWorkspace(ctx),
    listIssues(ctx, { projectId: id, status: "resolved", limit: 5 }),
  ]);
  const aiReady = ws.ai_enabled && Boolean(await resolveProvider(ctx.workspaceId));
  // AI summary: the latest successful diagnosis of the most severe open issue (labelled as AI)
  const top = issues[0];
  const [topDx] = top
    ? await tx(ctx, (sql) => sql.query<{ output: { summary: string; plain_english: string; confidence: string }; model: string; provider_kind: string }>(`SELECT output, model, provider_kind FROM diagnoses WHERE issue_id=$1 AND status='ok' ORDER BY created_at DESC LIMIT 1`, [top.id]))
    : [];
  const kinds = ["github", "sentry", "vercel"] as const;

  return (
    <div className="grid-2">
      <div className="stack" style={{ ["--gap" as string]: "20px" }}>
        <Panel title="Summary" pad>
          <div className="stack">
            <p>
              <strong>{p.health === "healthy" ? "Nothing needs attention." : p.health_reason + "."}</strong>{" "}
              <span className="muted">
                {p.open_issues} open issue{p.open_issues === 1 ? "" : "s"}
                {p.last_deploy ? `, last production deploy ${ago(p.last_deploy.created_at)} (${p.last_deploy.status})` : ", no deployments recorded"}
                {p.checks ? `, ${p.checks - p.checks_failing}/${p.checks} checks passing` : ", no uptime checks"}.
              </span>
            </p>
            {topDx && (
              <div className="notice stack" style={{ ["--gap" as string]: "6px" }}>
                <span className="eyebrow">
                  AI diagnosis of the top issue · {topDx.provider_kind} {topDx.model} · {topDx.output.confidence} confidence
                </span>
                <span>{topDx.output.plain_english}</span>
                <ArrowLink href={`/app/issues/${top.id}`}>Open the issue and its evidence</ArrowLink>
              </div>
            )}
          </div>
        </Panel>

        <Panel title="Open issues" action={<ArrowLink href={`/app/projects/${id}/issues`}>All issues</ArrowLink>}>
          {issues.length ? (
            <div className="list">
              {issues.map((i) => (
                <Link key={i.id} href={`/app/issues/${i.id}`} className="item" style={{ ["--cols" as string]: "64px minmax(0,1fr) auto" }}>
                  <Severity s={i.severity} />
                  <div style={{ minWidth: 0 }}>
                    <div className="item-title truncate">{i.title}</div>
                    <div className="item-meta">
                      <span>{i.occurrences}×</span>
                      <span>last {ago(i.last_seen)}</span>
                      <span>{i.source}</span>
                      {i.first_deployment_id && <span style={{ color: "var(--warn)" }}>after a deploy</span>}
                    </div>
                  </div>
                  <IssueStatus status={i.status} />
                </Link>
              ))}
            </div>
          ) : (
            <Empty title="No open issues">{integrations.some((g) => g.kind === "sentry") || checks.length ? "Sources are connected and nothing is open." : "Connect Sentry or add an uptime check to start receiving issues."}</Empty>
          )}
        </Panel>

        <Panel title="Ask about this application" pad>
          <AskBox projectId={id} aiReady={aiReady} />
        </Panel>
      </div>

      <div className="stack" style={{ ["--gap" as string]: "20px" }}>
        <Panel title="Connections" action={<ArrowLink href={`/app/projects/${id}/integrations`}>Manage</ArrowLink>}>
          <div className="list">
            {kinds.map((k) => {
              const g = integrations.find((x) => x.kind === k);
              return (
                <div className="item" key={k}>
                  <span>{{ github: "GitHub", sentry: "Sentry", vercel: "Vercel" }[k]}</span>
                  {g ? <span className={`badge ${g.status === "connected" ? "badge-ok" : "badge-bad"}`}>{g.status === "connected" ? (g.last_event_at ? `Last event ${ago(g.last_event_at)}` : "Connected") : "Error"}</span> : <span className="badge badge-outline">Not connected</span>}
                </div>
              );
            })}
            {checks.map((c) => (
              <div className="item" key={c.id}>
                <div style={{ minWidth: 0 }}>
                  <div className="truncate small">{c.url.replace(/^https?:\/\//, "")}</div>
                  <div className="spark" aria-label="Last check results" style={{ marginTop: 6 }}>
                    {[...c.results].reverse().map((r, i) => (
                      <span key={i} data-bad={!r.ok || undefined} style={{ height: `${r.ok ? Math.max(25, Math.min(100, ((r.latency_ms ?? 0) / 1500) * 100)) : 100}%` }} title={`${r.ok ? "OK" : "FAIL"} ${r.status_code ?? ""} ${r.latency_ms ?? ""}ms`} />
                    ))}
                  </div>
                </div>
                <span className={`badge ${c.last_ok === false ? "badge-bad" : c.last_ok ? "badge-ok" : "badge-outline"}`}>{c.last_ok === null ? "Not run" : c.last_ok ? `${c.results[0]?.latency_ms ?? "?"} ms` : "Failing"}</span>
              </div>
            ))}
          </div>
        </Panel>

        <Panel title="Recent deployments" action={<ArrowLink href={`/app/projects/${id}/deployments`}>All</ArrowLink>}>
          {deploys.length ? (
            <div className="list">
              {deploys.map((d) => (
                <div className="item" key={d.id}>
                  <div style={{ minWidth: 0 }}>
                    <div className="truncate small">{d.commit_message ?? "Deployment"}</div>
                    <div className="item-meta">
                      <span className="mono">{d.commit_sha?.slice(0, 7) ?? "—"}</span>
                      <span>{ago(d.created_at)}</span>
                      {d.new_issues > 0 && <span style={{ color: "var(--warn)" }}>+{d.new_issues} issue</span>}
                    </div>
                  </div>
                  <DeployStatus status={d.status} />
                </div>
              ))}
            </div>
          ) : (
            <Empty title="No deployments">Connect Vercel to record deployments.</Empty>
          )}
        </Panel>

        {resolved.length > 0 && (
          <Panel title="Recent incidents">
            <div className="list">
              {resolved.map((i) => (
                <Link key={i.id} href={`/app/issues/${i.id}`} className="item">
                  <span className="truncate small">{i.title}</span>
                  <IssueStatus status={i.status} resolution={i.resolution} />
                </Link>
              ))}
            </div>
          </Panel>
        )}
      </div>
    </div>
  );
}
