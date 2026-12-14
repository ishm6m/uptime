import Link from "next/link";
import { ago, Demo, Empty, iso, Panel } from "@/components/ui";
import { activity } from "@/lib/projects";
import { requireWorkspaceOf } from "@/lib/session";

export default async function Activity({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx } = await requireWorkspaceOf("projects", id);
  const events = await activity(ctx, id, 150);
  return (
    <Panel title="Events" action={<span className="small muted">raw signals received, newest first</span>}>
      {events.length ? (
        <div className="timeline">
          {events.map((e) => (
            <div className="tl-item" key={e.id}>
              <span className="tl-dot" data-kind={e.kind} />
              <div style={{ minWidth: 0 }}>
                <div className="truncate">{e.issue_id ? <Link href={`/app/issues/${e.issue_id}`}>{e.title}</Link> : e.title}</div>
                <div className="item-meta">
                  <span>{e.source}</span>
                  <span>{e.kind}</span>
                  {e.message && e.message !== e.title && <span className="truncate" style={{ maxWidth: 420 }}>{e.message}</span>}
                  <Demo on={e.is_demo} />
                </div>
              </div>
              <span className="small faint" title={iso(e.occurred_at)}>
                {ago(e.occurred_at)}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <Empty title="No events yet">Webhook deliveries, deployments and check failures are listed here as they arrive.</Empty>
      )}
    </Panel>
  );
}
