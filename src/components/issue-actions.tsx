"use client";

import { createGithubIssueAction, diagnoseAction, issueTransitionAction, markDeployedAction, reportFixAction } from "@/app/actions";
import { ActionForm, Submit } from "./client";

const LABELS: Record<string, string> = {
  acknowledge: "Acknowledge",
  investigate: "Mark investigating",
  ignore: "Ignore",
  unignore: "Stop ignoring",
  resolve_manual: "Resolve manually",
  reopen: "Reopen",
};

export function TransitionButtons({ id, actions }: { id: string; actions: string[] }) {
  return (
    <div className="row wrap" style={{ ["--gap" as string]: "6px" }}>
      {actions.map((a) => (
        <ActionForm key={a} action={issueTransitionAction} className="">
          <input type="hidden" name="id" value={id} />
          <input type="hidden" name="action" value={a} />
          <Submit className={`btn btn-sm ${a === "ignore" ? "btn-ghost" : ""}`}>{LABELS[a]}</Submit>
        </ActionForm>
      ))}
    </div>
  );
}

export function DiagnoseButton({ id, again }: { id: string; again: boolean }) {
  return (
    <ActionForm action={diagnoseAction} className="stack">
      <input type="hidden" name="id" value={id} />
      <div>
        <Submit className={again ? "btn btn-ghost btn-sm" : "btn btn-primary btn-sm"} pendingText="Diagnosing… (reads evidence, calls your model)">
          {again ? "Re-run diagnosis" : "Diagnose with AI"}
        </Submit>
      </div>
    </ActionForm>
  );
}

export function ReportFixForm({ id }: { id: string }) {
  return (
    <ActionForm action={reportFixAction} resetOnSuccess>
      <input type="hidden" name="id" value={id} />
      <div className="field">
        <label htmlFor="summary">What was changed?</label>
        <textarea id="summary" name="summary" className="textarea" rows={2} required minLength={3} maxLength={2000} placeholder="Guarded against a missing price on discounted items" />
      </div>
      <div className="row wrap" style={{ ["--gap" as string]: "10px" }}>
        <div className="field grow">
          <label htmlFor="commit_sha">Commit SHA</label>
          <input id="commit_sha" name="commit_sha" className="input mono" placeholder="optional" />
        </div>
        <div className="field grow">
          <label htmlFor="pr_url">Pull request URL</label>
          <input id="pr_url" name="pr_url" className="input" placeholder="optional" />
        </div>
      </div>
      <label className="check">
        <input type="checkbox" name="deployed" /> Already deployed to production (starts verification now)
      </label>
      <div>
        <Submit className="btn btn-sm">Record fix</Submit>
      </div>
    </ActionForm>
  );
}

export function MarkDeployedButton({ id }: { id: string }) {
  return (
    <ActionForm action={markDeployedAction} className="stack">
      <input type="hidden" name="id" value={id} />
      <div>
        <Submit className="btn btn-sm">Fix is deployed: start verification</Submit>
      </div>
    </ActionForm>
  );
}

export function GithubIssueForm({ id, title, body, repo }: { id: string; title: string; body: string; repo: string }) {
  return (
    <ActionForm action={createGithubIssueAction}>
      <input type="hidden" name="id" value={id} />
      <p className="small muted">
        Preview and edit before anything is sent. This creates one issue in <span className="mono">{repo}</span> with the token you connected. Uptime removes secrets, email and IP addresses it recognises once more before sending; read the text yourself too.
      </p>
      <div className="field">
        <label htmlFor="gh-title">Title</label>
        <input id="gh-title" name="title" className="input" defaultValue={title} required maxLength={250} />
      </div>
      <div className="field">
        <label htmlFor="gh-body">Body</label>
        <textarea id="gh-body" name="body" className="textarea mono" rows={12} defaultValue={body} required />
      </div>
      <div>
        <Submit className="btn btn-primary btn-sm" pendingText="Creating on GitHub…">
          Create GitHub issue
        </Submit>
      </div>
    </ActionForm>
  );
}
