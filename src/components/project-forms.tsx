"use client";

import Link from "next/link";
import { useRef } from "react";
import { createProjectAction, deleteProjectAction, updateProjectAction } from "@/app/actions";
import { ActionForm, ConfirmSubmit, Submit } from "./client";
import { RepoSelect } from "./github-connect";

type P = { id: string; name: string; production_url: string | null; repo_full_name: string | null };

/** `repos`: repositories from connected GitHub accounts. An existing project changes its repository on the integrations page. */
function Fields({ p, repos = [] }: { p?: P; repos?: string[] }) {
  const name = useRef<HTMLInputElement>(null);
  const only = !p && repos.length === 1 ? repos[0].split("/")[1] : ""; // RepoSelect preselects it
  const suggested = useRef(only);
  const suggestName = (repo: string) => {
    if (!name.current || (name.current.value && name.current.value !== suggested.current)) return; // keep what the user typed
    name.current.value = suggested.current = repo.split("/")[1] ?? "";
  };
  return (
    <>
      {!p && repos.length > 0 && <RepoSelect name="repo_full_name" repos={repos} onChange={suggestName} />}
      <div className="field">
        <label htmlFor="name">Name</label>
        <input ref={name} id="name" name="name" className="input" defaultValue={p?.name ?? only} required maxLength={80} placeholder="Storefront" />
      </div>
      <div className="field">
        <label htmlFor="production_url">Production URL</label>
        <input id="production_url" name="production_url" className="input" defaultValue={p?.production_url ?? ""} placeholder="https://app.example.com" inputMode="url" />
        <span className="hint">Used for uptime checks and shown to your coding agent.</span>
      </div>
      {p && (
        <div className="field">
          <span className="label">GitHub repository</span>
          <input type="hidden" name="repo_full_name" value={p.repo_full_name ?? ""} />
          <span>
            {p.repo_full_name ?? "None"} · <Link className="link" href={`/app/projects/${p.id}/integrations#github`}>Change</Link>
          </span>
        </div>
      )}
    </>
  );
}

export function NewProjectForm({ repos }: { repos: string[] }) {
  return (
    <ActionForm action={createProjectAction}>
      <Fields repos={repos} />
      <label className="check">
        <input type="checkbox" name="add_check" defaultChecked /> Add an HTTP check for the production URL (every 5 minutes)
      </label>
      <div className="row">
        <Submit pendingText="Creating…">Create project</Submit>
      </div>
    </ActionForm>
  );
}

export function EditProjectForm({ p }: { p: P }) {
  return (
    <ActionForm action={updateProjectAction}>
      <input type="hidden" name="id" value={p.id} />
      <Fields p={p} />
      <div className="row">
        <Submit pendingText="Saving…">Save</Submit>
      </div>
    </ActionForm>
  );
}

export function DeleteProjectForm({ id }: { id: string }) {
  return (
    <ActionForm action={deleteProjectAction}>
      <input type="hidden" name="id" value={id} />
      <div>
        <ConfirmSubmit message="Deletes the project, its integrations, checks, events, issues and diagnoses. This cannot be undone.">Delete project</ConfirmSubmit>
      </div>
    </ActionForm>
  );
}
