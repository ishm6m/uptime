import { DeleteProjectForm, EditProjectForm } from "@/components/project-forms";
import { ClearDemoButton } from "@/components/workspace-forms";
import { Panel } from "@/components/ui";
import { getProject } from "@/lib/projects";
import { requireWorkspaceOf } from "@/lib/session";

export default async function ProjectSettings({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx } = await requireWorkspaceOf("projects", id);
  const p = await getProject(ctx, id);
  if (ctx.role === "member") return <div className="notice">Only workspace admins can change project settings.</div>;
  return (
    <div className="grid-even">
      <Panel title="Project" pad>
        <EditProjectForm p={p} />
      </Panel>
      <Panel title="Danger zone" pad>
        <div className="stack">
          {p.is_demo ? (
            <>
              <p className="small muted">This is the demo project. Removing it deletes only sample data.</p>
              <ClearDemoButton />
            </>
          ) : (
            <>
              <p className="small muted">Disconnect integrations first if you also want to revoke tokens at the provider.</p>
              <DeleteProjectForm id={id} />
            </>
          )}
        </div>
      </Panel>
    </div>
  );
}
