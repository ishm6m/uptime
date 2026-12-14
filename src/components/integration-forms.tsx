"use client";

import {
  connectIntegrationAction,
  createCheckAction,
  deleteCheckAction,
  disconnectIntegrationAction,
  revealSecretAction,
  runCheckAction,
  syncVercelAction,
  toggleCheckAction,
} from "@/app/actions";
import { ActionForm, ConfirmSubmit, Submit } from "./client";

function Input({ name, label, hint, type = "text", required, placeholder, mono }: { name: string; label: string; hint?: React.ReactNode; type?: string; required?: boolean; placeholder?: string; mono?: boolean }) {
  return (
    <div className="field">
      <label htmlFor={name}>{label}</label>
      <input id={name} name={name} type={type} className={`input${mono ? " mono" : ""}`} required={required} placeholder={placeholder} autoComplete="off" spellCheck={false} />
      {hint && <span className="hint">{hint}</span>}
    </div>
  );
}

export function ConnectForm({ projectId, kind, connected, defaultRepo }: { projectId: string; kind: "github" | "sentry" | "vercel"; connected: boolean; defaultRepo?: string | null }) {
  return (
    <ActionForm action={connectIntegrationAction}>
      <input type="hidden" name="project_id" value={projectId} />
      <input type="hidden" name="kind" value={kind} />
      {kind === "github" && (
        <>
          <Input name="token" label="Fine-grained personal access token" type="password" required mono hint="Only this repository. Contents: Read and Metadata: Read. Add Issues: Read and write only if you want Uptime to create GitHub issues (always with your confirmation)." />
          <div className="field">
            <label htmlFor="repo">Repository</label>
            <input id="repo" name="repo" className="input mono" defaultValue={defaultRepo ?? ""} placeholder="owner/name" required />
          </div>
        </>
      )}
      {kind === "sentry" && (
        <>
          <Input name="client_secret" label="Client Secret" type="password" required mono hint="From your Sentry internal integration. Used only to verify webhook signatures." />
          <Input name="project" label="Sentry project (recommended)" placeholder="my-app" mono hint="Slug or numeric ID. Sentry sends the errors of all projects in the organization; Uptime keeps only this one." />
          <Input name="org_slug" label="Organization slug (recommended)" placeholder="acme" hint="With the auth token, Uptime fetches stack traces and checks whether an error came back after a fix." />
          <Input name="auth_token" label="Auth token (recommended)" type="password" mono hint="The internal integration's token. Needs Issue & Event: Read. Without it, most fixes cannot be verified." />
          <Input name="base_url" label="Sentry URL (self-hosted only)" placeholder="https://sentry.io" />
        </>
      )}
      {kind === "vercel" && (
        <>
          <Input name="webhook_secret" label="Webhook secret" type="password" mono hint="Vercel shows this once when you create the webhook. Leave empty on first connect to get the webhook URL, then save again with the secret." />
          <Input name="vercel_project_id" label="Vercel project ID (optional)" placeholder="prj_…" mono hint="Filters webhooks to this project and enables deployment sync." />
          <Input name="access_token" label="Access token (optional)" type="password" mono hint="Read-only use: lists recent deployments for backfill. Scope it to one team." />
          <Input name="team_id" label="Team ID (optional)" placeholder="team_…" mono />
        </>
      )}
      <div>
        <Submit className="btn btn-primary btn-sm" pendingText="Validating with the provider…">
          {connected ? "Save and re-validate" : "Connect"}
        </Submit>
      </div>
      {connected && <p className="hint">Saving replaces the stored credentials. Re-enter optional tokens you want to keep.</p>}
    </ActionForm>
  );
}

export function IntegrationControls({ projectId, id, kind, hasToken }: { projectId: string; id: string; kind: string; hasToken: boolean }) {
  return (
    <div className="row wrap" style={{ ["--gap" as string]: "6px" }}>
      {kind !== "github" && (
        <ActionForm action={revealSecretAction} className="">
          <input type="hidden" name="project_id" value={projectId} />
          <input type="hidden" name="id" value={id} />
          <Submit className="btn btn-ghost btn-sm">Show signing secret</Submit>
        </ActionForm>
      )}
      {kind === "vercel" && hasToken && (
        <ActionForm action={syncVercelAction} className="">
          <input type="hidden" name="project_id" value={projectId} />
          <input type="hidden" name="id" value={id} />
          <Submit className="btn btn-ghost btn-sm">Sync deployments</Submit>
        </ActionForm>
      )}
      <ActionForm action={disconnectIntegrationAction} className="">
        <input type="hidden" name="project_id" value={projectId} />
        <input type="hidden" name="id" value={id} />
        <ConfirmSubmit message="Deletes stored credentials.">Disconnect</ConfirmSubmit>
      </ActionForm>
    </div>
  );
}

export function AddCheckForm({ projectId, defaultUrl }: { projectId: string; defaultUrl?: string | null }) {
  return (
    <ActionForm action={createCheckAction} resetOnSuccess>
      <input type="hidden" name="project_id" value={projectId} />
      <div className="field">
        <label htmlFor="url">URL</label>
        <input id="url" name="url" className="input" defaultValue={defaultUrl ?? ""} placeholder="https://app.example.com/api/health" required inputMode="url" />
      </div>
      <div className="row wrap" style={{ ["--gap" as string]: "10px", alignItems: "flex-start" }}>
        <div className="field">
          <label htmlFor="interval_seconds">Every</label>
          <select id="interval_seconds" name="interval_seconds" className="select" defaultValue="300">
            <option value="60">1 minute</option>
            <option value="300">5 minutes</option>
            <option value="900">15 minutes</option>
            <option value="3600">1 hour</option>
          </select>
        </div>
        <div className="field" style={{ width: 110 }}>
          <label htmlFor="expected_status">Status</label>
          <input id="expected_status" name="expected_status" className="input" defaultValue="200" inputMode="numeric" />
        </div>
        <div className="field" style={{ width: 120 }}>
          <label htmlFor="timeout_ms">Timeout (ms)</label>
          <input id="timeout_ms" name="timeout_ms" className="input" defaultValue="10000" inputMode="numeric" />
        </div>
        <div className="field grow">
          <label htmlFor="expected_text">Body contains (optional)</label>
          <input id="expected_text" name="expected_text" className="input" placeholder='"ok"' />
        </div>
      </div>
      <div>
        <Submit className="btn btn-sm" pendingText="Adding and running…">
          Add check and run it
        </Submit>
      </div>
    </ActionForm>
  );
}

export function CheckControls({ projectId, id, enabled }: { projectId: string; id: string; enabled: boolean }) {
  return (
    <div className="row wrap" style={{ ["--gap" as string]: "6px" }}>
      <ActionForm action={runCheckAction} className="">
        <input type="hidden" name="project_id" value={projectId} />
        <input type="hidden" name="id" value={id} />
        <Submit className="btn btn-ghost btn-sm" pendingText="Running…" disabled={!enabled}>
          Run now
        </Submit>
      </ActionForm>
      <ActionForm action={toggleCheckAction} className="">
        <input type="hidden" name="project_id" value={projectId} />
        <input type="hidden" name="id" value={id} />
        <input type="hidden" name="enabled" value={String(!enabled)} />
        <Submit className="btn btn-ghost btn-sm">{enabled ? "Pause" : "Resume"}</Submit>
      </ActionForm>
      <ActionForm action={deleteCheckAction} className="">
        <input type="hidden" name="project_id" value={projectId} />
        <input type="hidden" name="id" value={id} />
        <ConfirmSubmit message="Delete check and its history?">Delete</ConfirmSubmit>
      </ActionForm>
    </div>
  );
}
