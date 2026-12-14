import { ago, Demo, DeployStatus, Empty, iso, Panel } from "@/components/ui";
import { projectDeployments } from "@/lib/projects";
import { requireWorkspaceOf } from "@/lib/session";

export default async function Deployments({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx } = await requireWorkspaceOf("projects", id);
  const deploys = await projectDeployments(ctx, id, 100);
  return (
    <Panel title="Deployments" action={<span className="small muted">from Vercel webhooks and sync</span>}>
      {deploys.length ? (
        <div className="list">
          {deploys.map((d) => (
            <div key={d.id} className="item" style={{ ["--cols" as string]: "minmax(0,1fr) 150px 90px" }}>
              <div style={{ minWidth: 0 }}>
                <div className="row">
                  <span className="item-title truncate">{d.commit_message ?? "Deployment"}</span>
                  <Demo on={d.is_demo} />
                </div>
                <div className="item-meta">
                  <span className="mono">{d.commit_sha?.slice(0, 7) ?? "no commit"}</span>
                  {d.branch && <span>{d.branch}</span>}
                  {d.author && <span>{d.author}</span>}
                  <span>{d.environment}</span>
                  <span title={iso(d.created_at)}>{ago(d.created_at)}</span>
                  {d.url && (
                    <a className="link" href={d.url.startsWith("http") ? d.url : `https://${d.url}`} target="_blank" rel="noreferrer noopener">
                      preview
                    </a>
                  )}
                </div>
              </div>
              <span className="small" style={{ color: d.new_issues ? "var(--warn)" : "var(--fg-4)" }}>
                {d.new_issues ? `${d.new_issues} new issue${d.new_issues > 1 ? "s" : ""} after` : "no new issues"}
              </span>
              <DeployStatus status={d.status} />
            </div>
          ))}
        </div>
      ) : (
        <Empty title="No deployments recorded">Connect Vercel on the Integrations tab. Uptime links new issues to the production deploy that preceded them.</Empty>
      )}
    </Panel>
  );
}
