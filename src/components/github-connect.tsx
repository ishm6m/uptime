"use client";

import { GithubIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { useActionState, useEffect } from "react";
import { connectGithubAction, connectIntegrationAction, disconnectGithubAccountAction, removeGithubAppAction } from "@/app/actions";
import type { GithubPicker } from "@/lib/integrations/github-app";
import { ActionForm, ConfirmSubmit, Submit } from "./client";

/**
 * `install` opens GitHub's repository chooser; the default signs in and reuses an existing installation.
 * `firstTime` explains that GitHub will also ask to create the workspace's app.
 */
export function ConnectGithubButton({ next, projectId, install, firstTime }: { next: string; projectId?: string; install?: boolean; firstTime?: boolean }) {
  const [state, action] = useActionState(connectGithubAction, undefined);
  useEffect(() => {
    const create = state?.data as { url: string; manifest: string } | undefined;
    if (!create) return;
    // GitHub only accepts a new app as a form POST from the browser
    const form = Object.assign(document.createElement("form"), { method: "post", action: create.url });
    form.append(Object.assign(document.createElement("input"), { type: "hidden", name: "manifest", value: create.manifest }));
    document.body.append(form);
    form.submit();
    form.remove();
  }, [state]);
  return (
    <form action={action} className={firstTime ? "stack" : undefined}>
      <input type="hidden" name="next" value={next} />
      {projectId && <input type="hidden" name="project_id" value={projectId} />}
      {install && <input type="hidden" name="to" value="install" />}
      <div>
        <Submit className={install ? "btn btn-ghost btn-sm" : "btn btn-primary"} pendingText="Opening GitHub…">
          {install ? (
            "Choose repositories on GitHub"
          ) : (
            <>
              <HugeiconsIcon icon={GithubIcon} size={16} aria-hidden /> Connect GitHub
            </>
          )}
        </Submit>
      </div>
      {firstTime && <p className="hint">GitHub will ask you to create a connection for this workspace, choose repositories, and approve. About a minute, once.</p>}
      {state?.error && (
        <div className="notice notice-bad" role="alert">
          {state.error}
        </div>
      )}
    </form>
  );
}

export function RepoSelect({ name, repos, defaultValue = "", required, onChange }: { name: string; repos: string[]; defaultValue?: string; required?: boolean; onChange?: (repo: string) => void }) {
  return (
    <div className="field">
      <label htmlFor={name}>GitHub repository</label>
      <select id={name} name={name} className="select" defaultValue={repos.includes(defaultValue) ? defaultValue : !defaultValue && repos.length === 1 ? repos[0] : ""} required={required} onChange={(e) => onChange?.(e.target.value)}>
        <option value="">{required ? "Choose a repository" : "No repository"}</option>
        {repos.map((r) => (
          <option key={r}>{r}</option>
        ))}
      </select>
    </div>
  );
}

export function MissingRepo({ next, projectId }: { next: string; projectId?: string }) {
  return (
    <div className="row wrap small muted">
      Repository missing? <ConnectGithubButton next={next} projectId={projectId} install />
    </div>
  );
}

/** GitHub card on a project's integrations page. */
export function ProjectGithub({ projectId, picker, repo, connected }: { projectId: string; picker: GithubPicker; repo: string | null; connected: boolean }) {
  const next = `/app/projects/${projectId}/integrations`;
  if (!picker.accounts) return <ConnectGithubButton next={next} projectId={projectId} firstTime={picker.firstTime} />;
  return (
    <div className="stack">
      {picker.repos.length > 0 && (
        <ActionForm action={connectIntegrationAction}>
          <input type="hidden" name="project_id" value={projectId} />
          <input type="hidden" name="kind" value="github" />
          <RepoSelect name="repo" repos={picker.repos} defaultValue={repo ?? ""} required />
          <div>
            <Submit className="btn btn-primary btn-sm" pendingText="Checking access…">
              {connected ? "Save" : "Use this repository"}
            </Submit>
          </div>
        </ActionForm>
      )}
      <MissingRepo next={next} projectId={projectId} />
    </div>
  );
}

export function DisconnectGithubAccount({ id }: { id: string }) {
  return (
    <ActionForm action={disconnectGithubAccountAction} className="">
      <input type="hidden" name="id" value={id} />
      <ConfirmSubmit message="Also disconnects projects that use it.">Disconnect</ConfirmSubmit>
    </ActionForm>
  );
}

export function RemoveGithubApp() {
  return (
    <ActionForm action={removeGithubAppAction} className="">
      <ConfirmSubmit message="Disconnects every project that uses it.">Remove GitHub app</ConfirmSubmit>
    </ActionForm>
  );
}

const RESULT: Record<string, { tone: string; text: string }> = {
  connected: { tone: "ok", text: "GitHub connected." },
  cancelled: { tone: "warn", text: "You cancelled on GitHub. Nothing was connected." },
  expired: { tone: "bad", text: "That GitHub sign-in expired or was started by someone else. Click Connect GitHub again." },
  pending: { tone: "warn", text: "GitHub asked an organization owner to approve Uptime. Click Connect GitHub again once they approve." },
  failed: { tone: "bad", text: "GitHub could not be connected. Try again; if it keeps failing, the server log has the reason." },
};

/** Outcome of a round trip, from `?github=` on the page the user started from. */
export function GithubNotice({ result }: { result?: string | string[] }) {
  const r = typeof result === "string" && Object.hasOwn(RESULT, result) ? RESULT[result] : null;
  return r && (
    <div className={`notice notice-${r.tone}`} role={r.tone === "bad" ? "alert" : "status"}>
      {r.text}
    </div>
  );
}
