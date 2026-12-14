import Link from "next/link";
import { TabLink } from "@/components/nav-link";
import { Demo, HealthStatus } from "@/components/ui";
import { getProject } from "@/lib/projects";
import { requireWorkspaceOf } from "@/lib/session";

export default async function ProjectLayout({ children, params }: { children: React.ReactNode; params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx } = await requireWorkspaceOf("projects", id);
  const p = await getProject(ctx, id);
  const base = `/app/projects/${id}`;
  return (
    <div className="page" style={{ paddingTop: 24 }}>
      <div className="stack" style={{ ["--gap" as string]: "14px" }}>
        <div className="page-head" style={{ alignItems: "flex-start" }}>
          <div style={{ minWidth: 0 }}>
            <div className="crumbs">
              <Link href="/app">Overview</Link> <span>/</span> <span>Project</span>
            </div>
            <div className="row wrap" style={{ ["--gap" as string]: "12px" }}>
              <h1>{p.name}</h1>
              <Demo on={p.is_demo} />
              <HealthStatus health={p.health} />
            </div>
            <div className="item-meta" style={{ marginTop: 8 }}>
              {p.production_url ? (
                <a className="link" href={p.production_url} target="_blank" rel="noreferrer noopener">
                  {p.production_url.replace(/^https?:\/\//, "")}
                </a>
              ) : (
                <span>No production URL</span>
              )}
              {p.repo_full_name && <span className="mono">{p.repo_full_name}</span>}
              <span>{p.health_reason}</span>
            </div>
          </div>
        </div>
        <nav className="tabs" aria-label="Project">
          <TabLink href={base} exact>Overview</TabLink>
          <TabLink href={`${base}/issues`}>Issues{p.open_issues ? ` · ${p.open_issues}` : ""}</TabLink>
          <TabLink href={`${base}/deployments`}>Deployments</TabLink>
          <TabLink href={`${base}/integrations`}>Integrations</TabLink>
          <TabLink href={`${base}/activity`}>Activity</TabLink>
          <TabLink href={`${base}/settings`}>Settings</TabLink>
        </nav>
      </div>
      {children}
    </div>
  );
}
