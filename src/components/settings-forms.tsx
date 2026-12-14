"use client";

import { useActionState, useState } from "react";
import {
  addMemberAction,
  addProviderAction,
  createTokenAction,
  discoverModelsAction,
  removeProviderAction,
  revokeTokenAction,
  setDefaultProviderAction,
  testProviderAction,
  updateModelAction,
  updateWorkspaceAction,
  type ActionState,
} from "@/app/actions";
import { ActionForm, ConfirmSubmit, Submit } from "./client";

export function CreateTokenForm() {
  return (
    <ActionForm action={createTokenAction} resetOnSuccess>
      <div className="row wrap" style={{ alignItems: "flex-end" }}>
        <div className="field grow">
          <label htmlFor="token-name">Token name</label>
          <input id="token-name" name="name" className="input" placeholder="Claude Code on my laptop" required maxLength={80} />
        </div>
        <Submit className="btn btn-primary">Create token</Submit>
      </div>
    </ActionForm>
  );
}

export function RevokeTokenForm({ id }: { id: string }) {
  return (
    <ActionForm action={revokeTokenAction} className="">
      <input type="hidden" name="id" value={id} />
      <ConfirmSubmit message="Agents using it lose access.">Revoke</ConfirmSubmit>
    </ActionForm>
  );
}

export function WorkspaceForm({ name, aiEnabled, observation }: { name: string; aiEnabled: boolean; observation: number }) {
  return (
    <ActionForm action={updateWorkspaceAction}>
      <div className="field">
        <label htmlFor="ws-name">Name</label>
        <input id="ws-name" name="name" className="input" defaultValue={name} required maxLength={80} />
      </div>
      <label className="check">
        <input type="checkbox" name="ai_enabled" defaultChecked={aiEnabled} />
        <span>
          AI features enabled
          <span className="hint" style={{ display: "block" }}>
            Off: no data is sent to any model. Detection, grouping, deploy correlation, fix packets and verification keep working.
          </span>
        </span>
      </label>
      <div className="field" style={{ maxWidth: 260 }}>
        <label htmlFor="observation_minutes">Verification window (minutes)</label>
        <input id="observation_minutes" name="observation_minutes" className="input" type="number" min={1} max={1440} defaultValue={observation} />
        <span className="hint">Minimum quiet time after a fix deploys before Uptime decides whether a fix is verified. Rare errors automatically get a longer window.</span>
      </div>
      <div>
        <Submit>Save</Submit>
      </div>
    </ActionForm>
  );
}

export function AddMemberForm() {
  return (
    <ActionForm action={addMemberAction} resetOnSuccess>
      <div className="stack" style={{ ["--gap" as string]: "10px" }}>
        <div className="field">
          <label htmlFor="member-email">Email of an existing Uptime user</label>
          <input id="member-email" name="email" type="email" className="input" required />
        </div>
        <div className="field">
          <label htmlFor="member-role">Role</label>
          <select id="member-role" name="role" className="select" defaultValue="member">
            <option value="member">Member: view and triage</option>
            <option value="admin">Admin: manage integrations and settings</option>
          </select>
        </div>
        <div>
          <Submit>Add</Submit>
        </div>
      </div>
    </ActionForm>
  );
}

const KIND_INFO: Record<string, { label: string; key: boolean; base?: string; model: string; local?: boolean }> = {
  ollama: { label: "Ollama (local)", key: false, base: "http://localhost:11434", model: "qwen2.5-coder:7b", local: true },
  openai: { label: "OpenAI", key: true, model: "" },
  anthropic: { label: "Anthropic", key: true, model: "" },
  gemini: { label: "Google Gemini", key: true, model: "" },
  openai_compatible: { label: "OpenAI-compatible (LM Studio, vLLM, LocalAI, OpenRouter…)", key: false, base: "http://localhost:1234/v1", model: "" },
  mock: { label: "Mock (offline testing, placeholder output)", key: false, model: "mock" },
};

export function AddProviderForm({ mock }: { mock: boolean }) {
  const [kind, setKind] = useState("ollama");
  const [models, discover, discovering] = useActionState<ActionState, FormData>(discoverModelsAction, undefined);
  const info = KIND_INFO[kind];
  const list = (models?.data as { models?: string[] } | undefined)?.models ?? [];
  return (
    <ActionForm action={addProviderAction}>
      <div className="field">
        <label htmlFor="kind">Provider</label>
        <select id="kind" name="kind" className="select" value={kind} onChange={(e) => setKind(e.target.value)}>
          {Object.entries(KIND_INFO).filter(([k]) => mock || k !== "mock").map(([k, v]) => (
            <option key={k} value={k}>
              {v.label}
            </option>
          ))}
        </select>
      </div>
      {(info.base || kind === "openai_compatible") && (
        <div className="field">
          <label htmlFor="base_url">Base URL</label>
          <input id="base_url" name="base_url" className="input mono" key={kind} defaultValue={info.base} required={kind === "openai_compatible"} />
          {info.local && <span className="hint">From Docker use http://host.docker.internal:11434. Data never leaves your machine.</span>}
        </div>
      )}
      {kind !== "mock" && (
        <div className="field">
          <label htmlFor="api_key">API key{info.key ? "" : " (if required)"}</label>
          <input id="api_key" name="api_key" type="password" className="input mono" required={info.key} autoComplete="off" />
          <span className="hint">Encrypted at rest (AES-256-GCM). Shown afterwards only as its last 4 characters.</span>
        </div>
      )}
      <div className="field">
        <label htmlFor="model">Model</label>
        <div className="row">
          <input id="model" name="model" className="input mono grow" list="model-list" key={kind} defaultValue={info.model} required placeholder="model id" />
          {kind !== "mock" && (
            <button type="submit" formAction={discover} formNoValidate className="btn btn-ghost btn-sm" disabled={discovering}>
              {discovering ? "Listing…" : "List models"}
            </button>
          )}
        </div>
        <datalist id="model-list">
          {list.map((m) => (
            <option key={m} value={m} />
          ))}
        </datalist>
        {models?.error && <span className="hint" style={{ color: "var(--bad)" }}>{models.error}</span>}
        {list.length > 0 && <span className="hint">{list.length} models available. Pick one from the suggestions.</span>}
      </div>
      {(kind === "ollama" || kind === "openai_compatible") && (
        <div className="field">
          <label htmlFor="json_mode">Structured output</label>
          <select id="json_mode" name="json_mode" className="select" defaultValue="on">
            <option value="on">Request JSON mode</option>
            <option value="off">Plain text (server does not support JSON mode)</option>
          </select>
        </div>
      )}
      <label className="check">
        <input type="checkbox" name="make_default" defaultChecked /> Use as the default for this workspace
      </label>
      <div>
        <Submit>Save provider</Submit>
      </div>
    </ActionForm>
  );
}

export function ProviderControls({ id, isDefault, model }: { id: string; isDefault: boolean; model: string }) {
  return (
    <div className="stack" style={{ ["--gap" as string]: "8px" }}>
      <div className="row wrap" style={{ ["--gap" as string]: "6px" }}>
        <ActionForm action={testProviderAction} className="">
          <input type="hidden" name="id" value={id} />
          <Submit className="btn btn-sm" pendingText="Testing…">
            Test
          </Submit>
        </ActionForm>
        {!isDefault && (
          <ActionForm action={setDefaultProviderAction} className="">
            <input type="hidden" name="id" value={id} />
            <Submit className="btn btn-ghost btn-sm">Make default</Submit>
          </ActionForm>
        )}
        <ActionForm action={removeProviderAction} className="">
          <input type="hidden" name="id" value={id} />
          <ConfirmSubmit message="Delete provider and key?">Remove</ConfirmSubmit>
        </ActionForm>
      </div>
      <ActionForm action={updateModelAction} className="">
        <input type="hidden" name="id" value={id} />
        <div className="row">
          <input name="model" className="input mono" defaultValue={model} aria-label="Model" style={{ height: 28 }} />
          <Submit className="btn btn-ghost btn-sm">Change model</Submit>
        </div>
      </ActionForm>
    </div>
  );
}
