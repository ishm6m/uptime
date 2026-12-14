import Link from "next/link";
import { LoadDemoButton } from "@/components/workspace-forms";
import { ago, Demo, DeployStatus, Empty, HealthStatus, IssueStatus, Panel, Severity } from "@/components/ui";
import { listIssues } from "@/lib/issues";
import { activity, listProjects, recentDeployments, recentlyResolved } from "@/lib/projects";
import { requireWorkspace } from "@/lib/session";

export const metadata = { title: "Overview" };

export default async function Dashboard() {
  const { ctx } = await requireWorkspace();
  const [projects, issues, deploys, resolved, events] = await Promise.all([
    listProjects(ctx),
    listIssues(ctx, { limit: 8 }),
    recentDeployments(ctx, 6),
    recentlyResolved(ctx),
    activity(ctx, null, 8),
  ]);

  if (!projects.length) {
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <h1>Overview</h1>
            <p className="sub">Nothing is monitored yet.</p>
          </div>
        </div>
        <section className="panel">
          <Empty
            title="Add your first application"
            action={
              <div className="row wrap">
                {ctx.role !== "member" && (
                  <Link href="/app/projects/new" className="btn btn-primary">
                    Add project
                  </Link>
                )}
                {ctx.role !== "member" && <LoadDemoButton />}
                <Link href="/app/onboarding" className="btn btn-ghost">
                  Setup checklist
                </Link>
              </div>
            }
          >
            Connect a repository, Sentry, Vercel and an HTTP check. Uptime shows only what those sources report, so this page stays empty until a real signal arrives.
          </Empty>
        </section>
      </div>
    );
  }

  const count = (h: string) => projects.filter((p) => p.health === h).length;
  const attention = count("degraded") + count("critical");
  const checks = projects.reduce((n, p) => n + p.checks, 0);
  const failing = projects.reduce((n, p) => n + p.checks_failing, 0);
  const openIssues = projects.reduce((n, p) => n + p.open_issues, 0);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Overview</h1>
          <p className="sub">{attention ? `${attention} of ${projects.length} applications need attention.` : `All ${projects.length} applications have no open problems that Uptime can see.`}</p>
        </div>
        {ctx.role !== "member" && (
          <Link href="/app/projects/new" className="btn">
            New project
          </Link>
        )}
      </div>

      <div className="metrics" role="list">
        {[
          ["Applications", projects.length, null],
          ["Healthy", count("healthy"), "ok"],
          ["Need attention", attention, attention ? "bad" : null],
          ["Open issues", openIssues, null],
          ["Resolved, 7 days", resolved.length, null],
          ["Uptime checks", checks ? `${checks - failing}/${checks}` : "—", failing ? "bad" : null],
        ].map(([label, value, tone]) => (
          <div className="metric" role="listitem" key={String(label)}>
            <span className="eyebrow">{label}</span>
            <span className="value" style={{ color: tone === "bad" ? "var(--bad)" : tone === "ok" && value ? "var(--ok)" : undefined }}>
              {value}
            </span>
          </div>
        ))}
      </div>

      <Panel title="Applications">
        <div className="list">
          {projects.map((p) => (
            <Link key={p.id} href={`/app/projects/${p.id}`} className="item" style={{ ["--cols" as string]: "minmax(0,1.4fr) 140px minmax(0,1fr) 90px" }}>
              <div style={{ minWidth: 0 }}>
                <div className="row">
                  <span className="item-title truncate">{p.name}</span>
                  <Demo on={p.is_demo} />
                </div>
                <div className="item-meta">
                  <span className="truncate">{p.production_url ?? "No production URL"}</span>
                  {p.repo_full_name && <span className="mono">{p.repo_full_name}</span>}
                </div>
              </div>
              <HealthStatus health={p.health} />
              <span className="small muted truncate">{p.health_reason}</span>
              <span className="small faint" style={{ textAlign: "right" }}>
                {p.integrations.length ? p.integrations.join(" · ") : "no integrations"}
              </span>
            </Link>
          ))}
        </div>
      </Panel>

      <div className="grid-2">
        <Panel title="Open issues" action={<span className="small muted">most severe first</span>}>
          {issues.length ? (
            <div className="list">
              {issues.map((i) => (
                <Link key={i.id} href={`/app/issues/${i.id}`} className="item" style={{ ["--cols" as string]: "64px minmax(0,1fr) auto" }}>
                  <Severity s={i.severity} />
                  <div style={{ minWidth: 0 }}>
                    <div className="item-title truncate">{i.title}</div>
                    <div className="item-meta">
                      <span>{i.project_name}</span>
                      <span>{i.occurrences}× · last {ago(i.last_seen)}</span>
                      <Demo on={i.is_demo} />
                    </div>
                  </div>
                  <IssueStatus status={i.status} />
                </Link>
              ))}
            </div>
          ) : (
            <Empty title="No open issues">Errors from Sentry and failing uptime checks appear here.</Empty>
          )}
        </Panel>

        <div className="stack" style={{ ["--gap" as string]: "20px" }}>
          <Panel title="Recent deployments">
            {deploys.length ? (
              <div className="list">
                {deploys.map((d) => (
                  <Link key={d.id} href={`/app/projects/${d.project_id}/deployments`} className="item">
                    <div style={{ minWidth: 0 }}>
                      <div className="truncate">{d.commit_message ?? d.commit_sha?.slice(0, 7) ?? "Deployment"}</div>
                      <div className="item-meta">
                        <span>{d.project_name}</span>
                        <span>{ago(d.created_at)}</span>
                        {d.new_issues > 0 && <span style={{ color: "var(--warn)" }}>{d.new_issues} new issue{d.new_issues > 1 ? "s" : ""} after</span>}
                        <Demo on={d.is_demo} />
                      </div>
                    </div>
                    <DeployStatus status={d.status} />
                  </Link>
                ))}
              </div>
            ) : (
              <Empty title="No deployments yet">Connect Vercel to see deployments and spot regressions.</Empty>
            )}
          </Panel>
          {resolved.length > 0 && (
            <Panel title="Recently resolved">
              <div className="list">
                {resolved.map((r) => (
                  <Link key={r.id} href={`/app/issues/${r.id}`} className="item">
                    <div style={{ minWidth: 0 }}>
                      <div className="truncate">{r.title}</div>
                      <div className="item-meta">
                        <span>{r.project_name}</span>
                        <span>{ago(r.resolved_at)}</span>
                      </div>
                    </div>
                    <IssueStatus status="resolved" resolution={r.resolution} />
                  </Link>
                ))}
              </div>
            </Panel>
          )}
        </div>
      </div>

      <Panel title="Recent events">
        {events.length ? (
          <div className="timeline">
            {events.map((e) => (
              <div className="tl-item" key={e.id}>
                <span className="tl-dot" data-kind={e.kind} />
                <div style={{ minWidth: 0 }}>
                  <div className="truncate">{e.issue_id ? <Link href={`/app/issues/${e.issue_id}`}>{e.title}</Link> : e.title}</div>
                  <div className="item-meta">
                    <span>{e.project_name}</span>
                    <span>{e.source}</span>
                    <Demo on={e.is_demo} />
                  </div>
                </div>
                <span className="small faint">{ago(e.occurred_at)}</span>
              </div>
            ))}
          </div>
        ) : (
          <Empty title="No events received yet">Webhooks and check results show up here as they arrive.</Empty>
        )}
      </Panel>
    </div>
  );
}
