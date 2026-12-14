import { ConnectGithubButton, DisconnectGithubAccount, GithubNotice, MissingRepo, RemoveGithubApp } from "@/components/github-connect";
import { AddMemberForm, WorkspaceForm } from "@/components/settings-forms";
import { ClearDemoButton, LoadDemoButton } from "@/components/workspace-forms";
import { ago, Panel } from "@/components/ui";
import { githubPicker, listGithubAccounts, ownGithubApp } from "@/lib/integrations/github-app";
import { listProjects } from "@/lib/projects";
import { requireWorkspace } from "@/lib/session";
import { auditLog, getWorkspace, members } from "@/lib/workspaces";

export const metadata = { title: "Workspace settings" };

export default async function Settings({ searchParams }: { searchParams: Promise<{ github?: string }> }) {
  const { ctx } = await requireWorkspace();
  const admin = ctx.role !== "member";
  const [ws, people, log, projects, accounts, app, picker] = await Promise.all([getWorkspace(ctx), members(ctx), admin ? auditLog(ctx, 50) : Promise.resolve([]), listProjects(ctx), listGithubAccounts(ctx), ownGithubApp(ctx), githubPicker(ctx)]);
  const hasDemo = projects.some((p) => p.is_demo);
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Workspace settings</h1>
          <p className="sub">Your role: {ctx.role}</p>
        </div>
      </div>
      <GithubNotice result={(await searchParams).github} />
      <div className="grid-even">
        <Panel title="General" pad>
          {admin ? <WorkspaceForm name={ws.name} aiEnabled={ws.ai_enabled} observation={ws.observation_minutes} /> : <p className="muted">Only admins can change workspace settings.</p>}
        </Panel>
        <div className="stack" style={{ ["--gap" as string]: "20px" }}>
          <Panel title="Members">
            <div className="list">
              {people.map((m) => (
                <div key={m.user_id} className="item">
                  <div style={{ minWidth: 0 }}>
                    <div className="truncate">{m.name || m.email}</div>
                    <div className="item-meta">{m.email}</div>
                  </div>
                  <span className="badge badge-outline">{m.role}</span>
                </div>
              ))}
            </div>
            {admin && (
              <div className="panel-body" style={{ borderTop: "1px solid var(--line)" }}>
                <AddMemberForm />
                <p className="hint" style={{ marginTop: 8 }}>The person must have signed up first. Email invitations are not built yet.</p>
              </div>
            )}
          </Panel>
          {admin && (
            <Panel title="GitHub accounts">
              {accounts.length > 0 && (
                <div className="list">
                  {accounts.map((a) => (
                    <div key={a.id} className="item">
                      <div style={{ minWidth: 0 }}>
                        <div className="truncate">{a.account_login}</div>
                        <div className="item-meta">
                          {a.repos.length} {a.repos.length === 1 ? "repository" : "repositories"} · updated {ago(a.updated_at)}
                        </div>
                      </div>
                      <DisconnectGithubAccount id={a.id} />
                    </div>
                  ))}
                </div>
              )}
              <div className="panel-body stack">
                {accounts.length ? <MissingRepo next="/app/settings" /> : <ConnectGithubButton next="/app/settings" firstTime={picker.firstTime} />}
                {app && (
                  <>
                    <p className="hint">
                      This workspace connects through its own GitHub app,{" "}
                      <a className="link" href={`https://github.com/apps/${app.slug}`} target="_blank" rel="noreferrer">
                        {app.slug}
                      </a>
                      . If GitHub shows a 404 page when you connect, the app was deleted there: remove it here and connect again.
                    </p>
                    <RemoveGithubApp />
                  </>
                )}
              </div>
            </Panel>
          )}
          {admin && (
            <Panel title="Demo data" pad>
              <div className="stack">
                <p className="small muted">A sample project with labelled demo errors and deployments, for exploring the product. Everything in it is labelled DEMO. Remove it when you start monitoring for real.</p>
                {hasDemo ? <ClearDemoButton /> : <LoadDemoButton label="Load demo project" />}
              </div>
            </Panel>
          )}
        </div>
      </div>
      {admin && (
        <Panel title="Audit log" action={<span className="small muted">security-relevant actions, newest first</span>}>
          {log.length ? (
            <table className="table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Actor</th>
                  <th>Action</th>
                  <th>Target</th>
                </tr>
              </thead>
              <tbody>
                {log.map((l) => (
                  <tr key={l.id}>
                    <td className="small muted" style={{ whiteSpace: "nowrap" }}>{ago(l.created_at)}</td>
                    <td className="small">{l.actor_type}{l.actor_id ? <span className="faint mono"> {l.actor_id.slice(0, 8)}</span> : null}</td>
                    <td className="mono small">{l.action}</td>
                    <td className="small muted">{l.target_type ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <div className="panel-body muted">No entries.</div>
          )}
        </Panel>
      )}
    </div>
  );
}
