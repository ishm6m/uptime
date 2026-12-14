import { ConnectGithubButton, GithubNotice, MissingRepo } from "@/components/github-connect";
import { NewProjectForm } from "@/components/project-forms";
import { githubPicker } from "@/lib/integrations/github-app";
import { requireWorkspace } from "@/lib/session";

export const metadata = { title: "New project" };

export default async function NewProject({ searchParams }: { searchParams: Promise<{ github?: string }> }) {
  const { ctx } = await requireWorkspace("admin");
  const picker = await githubPicker(ctx);
  return (
    <div className="page" style={{ maxWidth: 640 }}>
      <div className="page-head">
        <div>
          <h1>Add an application</h1>
          <p className="sub">
            {picker.accounts ? "Pick its GitHub repository." : "Connect GitHub, then pick its repository."} You can connect Sentry and Vercel next.
          </p>
        </div>
      </div>
      <GithubNotice result={(await searchParams).github} />
      {picker.accounts ? (
        <section className="panel panel-pad stack">
          <NewProjectForm repos={picker.repos} />
          <MissingRepo next="/app/projects/new" />
        </section>
      ) : (
        <>
          <section className="panel panel-pad stack">
            <p className="muted">Connect once, then pick a repository for each project. You choose which repositories Uptime can see.</p>
            <ConnectGithubButton next="/app/projects/new" firstTime={picker.firstTime} />
          </section>
          <details className="panel panel-pad">
            <summary className="muted" style={{ cursor: "pointer" }}>
              Add without GitHub
            </summary>
            <div style={{ marginTop: 16 }}>
              <NewProjectForm repos={[]} />
            </div>
          </details>
        </>
      )}
    </div>
  );
}
