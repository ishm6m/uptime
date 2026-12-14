import Link from "next/link";
import { ago, Demo, Empty, IssueStatus, Panel, Severity, Verification } from "@/components/ui";
import { listIssues } from "@/lib/issues";
import { requireWorkspaceOf } from "@/lib/session";

const FILTERS = [
  ["active", "Active"],
  ["fix_in_progress", "Fix in progress"],
  ["resolved", "Resolved"],
  ["ignored", "Ignored"],
  ["all", "All"],
] as const;

export default async function ProjectIssues({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<{ status?: string; q?: string }> }) {
  const { id } = await params;
  const { status = "active", q } = await searchParams;
  const { ctx } = await requireWorkspaceOf("projects", id);
  const issues = await listIssues(ctx, { projectId: id, status, q, limit: 100 });
  const base = `/app/projects/${id}/issues`;
  return (
    <Panel
      title={
        <nav className="seg" aria-label="Filter">
          {FILTERS.map(([k, label]) => (
            <Link key={k} href={`${base}?status=${k}${q ? `&q=${encodeURIComponent(q)}` : ""}`} aria-current={status === k ? "page" : undefined}>
              {label}
            </Link>
          ))}
        </nav>
      }
      action={
        <form>
          <input type="hidden" name="status" value={status} />
          <input name="q" className="input" defaultValue={q} placeholder="Search issues" style={{ height: 28, width: 200 }} aria-label="Search issues" />
        </form>
      }
    >
      {issues.length ? (
        <div className="list">
          {issues.map((i) => (
            <Link key={i.id} href={`/app/issues/${i.id}`} className="item" style={{ ["--cols" as string]: "64px minmax(0,1fr) auto" }}>
              <Severity s={i.severity} />
              <div style={{ minWidth: 0 }}>
                <div className="item-title truncate">{i.title}</div>
                <div className="item-meta">
                  <span>{i.occurrences}×</span>
                  <span>first {ago(i.first_seen)}</span>
                  <span>last {ago(i.last_seen)}</span>
                  <span>{i.source}</span>
                  {i.first_deployment_id && <span style={{ color: "var(--warn)" }}>after a deploy</span>}
                  <Demo on={i.is_demo} />
                </div>
              </div>
              <span className="row">
                <Verification v={i.verification} />
                <IssueStatus status={i.status} resolution={i.resolution} />
              </span>
            </Link>
          ))}
        </div>
      ) : (
        <Empty title={q ? "No issues match" : "Nothing here"}>{q ? "Try a different search." : "Issues are created from Sentry errors and failing uptime checks."}</Empty>
      )}
    </Panel>
  );
}
