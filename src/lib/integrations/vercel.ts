import { createHmac } from "node:crypto";
import { z } from "zod";
import { safeEqual } from "../crypto";
import type { DeploymentInfo, NormalizedEvent } from "../ingest";
import { httpJson, type Fetch } from "./http";

/** x-vercel-signature: hex HMAC-SHA1 of the raw body, keyed by the webhook secret. */
export function verifyVercel(rawBody: string, headers: Headers, secret: string): boolean {
  const sig = headers.get("x-vercel-signature");
  if (!sig) return false;
  return safeEqual(createHmac("sha1", secret).update(rawBody, "utf8").digest("hex"), sig);
}

const Meta = z.record(z.string(), z.unknown()).nullish();
const Webhook = z.object({
  id: z.string(),
  type: z.string(),
  createdAt: z.number(),
  payload: z.object({
    deployment: z.object({ id: z.string(), url: z.string().nullish(), name: z.string().nullish(), meta: Meta }).passthrough().optional(),
    project: z.object({ id: z.string() }).passthrough().nullish(),
    target: z.string().nullish(),
    links: z.object({ deployment: z.string().nullish() }).passthrough().nullish(),
  }).passthrough(),
}).passthrough();

const STATUS: Record<string, DeploymentInfo["status"] | undefined> = {
  "deployment.created": "building",
  "deployment.succeeded": "ready",
  "deployment.ready": "ready",
  "deployment.promoted": "ready",
  "deployment.error": "error",
  "deployment.canceled": "canceled",
};

const str = (v: unknown) => (typeof v === "string" && v ? v : null);

function commitFromMeta(meta: Record<string, unknown> | null | undefined) {
  return {
    commitSha: str(meta?.githubCommitSha) ?? str(meta?.gitlabCommitSha) ?? str(meta?.bitbucketCommitSha),
    commitMessage: str(meta?.githubCommitMessage) ?? str(meta?.gitlabCommitMessage) ?? str(meta?.bitbucketCommitMessage),
    branch: str(meta?.githubCommitRef) ?? str(meta?.gitlabCommitRef) ?? str(meta?.bitbucketCommitRef),
    author: str(meta?.githubCommitAuthorLogin) ?? str(meta?.githubCommitAuthorName) ?? str(meta?.gitlabCommitAuthorName),
  };
}

/** Deployment webhooks → normalized deployment events. Other types / other projects are ignored. */
export function normalizeVercel(body: unknown, cfg: { vercelProjectId?: string | null }): NormalizedEvent[] {
  const w = Webhook.parse(body);
  const status = STATUS[w.type];
  const d = w.payload.deployment;
  if (!status || !d) return [];
  if (cfg.vercelProjectId && w.payload.project?.id && w.payload.project.id !== cfg.vercelProjectId) return [];
  // "promoted" has no target: it means that the deployment now serves production
  const promoted = w.type === "deployment.promoted";
  const env = promoted || w.payload.target === "production" ? "production" : "preview";
  const c = commitFromMeta(d.meta);
  return [{
    source: "vercel",
    kind: "deployment",
    externalId: `webhook:${w.id}`,
    title: `Deployment ${promoted ? "promoted to production" : status === "building" ? "started" : status}${c.commitSha ? ` · ${c.commitSha.slice(0, 7)}` : ""}`,
    message: c.commitMessage,
    environment: env,
    occurredAt: new Date(w.createdAt),
    url: w.payload.links?.deployment ?? null,
    deployment: { externalId: d.id, status, environment: env, promoted, url: d.url ? `https://${d.url.replace(/^https?:\/\//, "")}` : null, ...c },
    payload: { type: w.type, deployment_id: d.id, project_id: w.payload.project?.id ?? null },
  }];
}

const ApiDeployment = z.object({
  uid: z.string(),
  url: z.string().nullish(),
  state: z.string().nullish(),
  readyState: z.string().nullish(),
  created: z.number(),
  ready: z.number().nullish(),
  target: z.string().nullish(),
  meta: Meta,
}).passthrough();

const API_STATUS: Record<string, DeploymentInfo["status"]> = { READY: "ready", ERROR: "error", CANCELED: "canceled", BUILDING: "building", QUEUED: "building", INITIALIZING: "building" };

/** Pull recent deployments (heals missed webhooks). Requires a token with read access to the project. */
export async function syncVercel(fetchImpl: Fetch, cfg: { token: string; vercelProjectId: string; teamId?: string | null }): Promise<NormalizedEvent[]> {
  const q = new URLSearchParams({ projectId: cfg.vercelProjectId, limit: "20" });
  if (cfg.teamId) q.set("teamId", cfg.teamId);
  const res = await httpJson<{ deployments: unknown[] }>(fetchImpl, `https://api.vercel.com/v6/deployments?${q}`, { headers: { authorization: `Bearer ${cfg.token}` } });
  return res.deployments.map((raw) => {
    const d = ApiDeployment.parse(raw);
    const status = API_STATUS[(d.state ?? d.readyState ?? "").toUpperCase()] ?? "building";
    const env = d.target === "production" ? "production" : "preview";
    const c = commitFromMeta(d.meta);
    return {
      source: "vercel",
      kind: "deployment" as const,
      externalId: `sync:${d.uid}:${status}`,
      title: `Deployment ${status === "building" ? "building" : status}${c.commitSha ? ` · ${c.commitSha.slice(0, 7)}` : ""}`,
      message: c.commitMessage,
      environment: env,
      occurredAt: new Date(status === "ready" && d.ready ? d.ready : d.created),
      deployment: { externalId: d.uid, status, environment: env, url: d.url ? `https://${d.url}` : null, ...c },
      payload: { synced: true },
    };
  });
}

export async function testVercel(fetchImpl: Fetch, cfg: { token: string; vercelProjectId: string; teamId?: string | null }) {
  const q = cfg.teamId ? `?teamId=${encodeURIComponent(cfg.teamId)}` : "";
  const p = await httpJson<{ name: string }>(fetchImpl, `https://api.vercel.com/v9/projects/${encodeURIComponent(cfg.vercelProjectId)}${q}`, { headers: { authorization: `Bearer ${cfg.token}` } });
  return `Connected to Vercel project "${p.name}"`;
}
