"use client";

import { clearDemoAction, createWorkspaceAction, loadDemoAction } from "@/app/actions";
import { ActionForm, Submit } from "./client";

export function CreateWorkspaceForm() {
  return (
    <ActionForm action={createWorkspaceAction}>
      <div className="field">
        <label htmlFor="name">Workspace name</label>
        <input id="name" name="name" className="input" placeholder="e.g. Acme, or your own name" required autoFocus maxLength={80} />
        <span className="hint">A workspace holds your projects, integrations and AI settings. You can invite teammates later.</span>
      </div>
      <Submit pendingText="Creating…">Create workspace</Submit>
    </ActionForm>
  );
}

export function LoadDemoButton({ label = "Explore with demo data" }: { label?: string }) {
  return (
    <ActionForm action={loadDemoAction} className="">
      <Submit className="btn btn-ghost" pendingText="Loading demo…">
        {label}
      </Submit>
    </ActionForm>
  );
}

export function ClearDemoButton() {
  return (
    <ActionForm action={clearDemoAction} className="stack">
      <Submit className="btn btn-danger btn-sm" pendingText="Removing…">
        Remove demo data
      </Submit>
    </ActionForm>
  );
}
