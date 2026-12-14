import { createHmac } from "node:crypto";
import { z } from "zod";
import { safeEqual } from "../crypto";
import { AppError } from "../errors";
import type { NormalizedEvent, StackFrame } from "../ingest";
import { httpJson, type Fetch } from "./http";
import { assertProviderUrl } from "../net";

/** Sentry-Hook-Signature: hex HMAC-SHA256 of the raw body, keyed by the integration Client Secret. */
export function verifySentry(rawBody: string, headers: Headers, secret: string): boolean {
  const sig = headers.get("sentry-hook-signature");
  if (!sig) return false;
  return safeEqual(createHmac("sha256", secret).update(rawBody, "utf8").digest("hex"), sig);
}

const Frame = z.object({
  filename: z.string().nullish(),
  abs_path: z.string().nullish(),
  function: z.string().nullish(),
  lineno: z.number().nullish(),
  colno: z.number().nullish(),
  in_app: z.boolean().nullish(),
}).passthrough();
const Exception = z.object({
  type: z.string().nullish(),
  value: z.string().nullish(),
  stacktrace: z.object({ frames: z.array(Frame).nullish() }).nullish(),
}).passthrough();

const SentryEvent = z.object({
  event_id: z.string(),
  issue_id: z.union([z.string(), z.number()]).transform(String),
  title: z.string().default("Error"),
  message: z.string().nullish(),
  culprit: z.string().nullish(),
  level: z.string().nullish(),
  environment: z.string().nullish(),
  datetime: z.string().nullish(),
  timestamp: z.union([z.string(), z.number()]).nullish(),
  web_url: z.string().nullish(),
  url: z.string().nullish(),
  project: z.union([z.string(), z.number()]).nullish(),
  release: z.string().nullish(),
  request: z.object({ url: z.string().nullish(), method: z.string().nullish() }).passthrough().nullish(),
  exception: z.object({ values: z.array(Exception).nullish() }).nullish(),
  tags: z.array(z.union([z.tuple([z.string(), z.string()]), z.object({ key: z.string(), value: z.string() })])).nullish(),
}).passthrough();

const SentryIssue = z.object({
  id: z.union([z.string(), z.number()]).transform(String),
  title: z.string(),
  culprit: z.string().nullish(),
  shortId: z.string().nullish(),
  permalink: z.string().nullish(),
  web_url: z.string().nullish(),
  level: z.string().nullish(),
  status: z.string().nullish(),
  substatus: z.string().nullish(),
  project: z.object({ id: z.union([z.string(), z.number()]).nullish(), slug: z.string().nullish() }).passthrough().nullish(),
  firstSeen: z.string().nullish(),
  lastSeen: z.string().nullish(),
  metadata: z.object({ type: z.string().nullish(), value: z.string().nullish() }).passthrough().nullish(),
}).passthrough();

const Envelope = z.object({ action: z.string(), data: z.record(z.string(), z.unknown()) }).passthrough();

export function stackFromException(values: z.infer<typeof Exception>[] | null | undefined): StackFrame[] | null {
  const ex = values?.at(-1);
  const frames = ex?.stacktrace?.frames;
  if (!frames?.length) return null;
  return frames.map((f) => ({ filename: f.filename ?? f.abs_path ?? null, function: f.function ?? null, lineno: f.lineno ?? null, colno: f.colno ?? null, in_app: f.in_app ?? null }));
}

/** A missing or unreadable time must not lose the event. */
const time = (v: string | number | null | undefined) => {
  const d = typeof v === "number" ? new Date(v * 1000) : v ? new Date(v) : null;
  return d && !Number.isNaN(d.getTime()) ? d : null;
};

/** One Sentry integration sends the issues of every project in the organization. `want` is a project slug or numeric id. */
function inProject(want: string | null | undefined, id: string | number | null | undefined, slug: string | null | undefined) {
  if (!want) return true;
  const got = /^\d+$/.test(want) ? id : slug;
  if (got == null || got === "") throw new AppError(`This Sentry webhook does not say which project it belongs to by ${/^\d+$/.test(want) ? "ID" : "slug"}. Set the Sentry project to its ${/^\d+$/.test(want) ? "slug" : "numeric ID"} instead.`);
  return String(got).toLowerCase() === want.toLowerCase();
}

function fromEvent(ev: z.infer<typeof SentryEvent>, via: "error" | "event_alert"): NormalizedEvent {
  const ex = ev.exception?.values?.at(-1);
  return {
    source: "sentry",
    kind: "error",
    externalId: `event:${ev.event_id}`,
    fingerprint: `sentry:${ev.issue_id}`,
    title: ev.title,
    message: ex?.value ? `${ex.type ?? "Error"}: ${ex.value}` : (ev.message ?? ev.title),
    level: ev.level ?? "error",
    environment: ev.environment ?? null,
    occurredAt: time(ev.datetime) ?? time(ev.timestamp) ?? new Date(),
    culprit: ev.culprit ?? null,
    stack: stackFromException(ev.exception?.values),
    url: ev.web_url ?? null,
    payload: { release: ev.release ?? null, request: ev.request ? { url: ev.request.url ?? null, method: ev.request.method ?? null } : null, sentry_issue_id: ev.issue_id, via },
  };
}

/** Sentry-Hook-Resource → normalized events. Unknown resources return [] (acknowledged, ignored). */
export function normalizeSentry(body: unknown, headers: Headers, cfg: { project?: string | null } = {}): NormalizedEvent[] {
  const resource = headers.get("sentry-hook-resource");
  const env = Envelope.parse(body);
  if (resource === "error" || resource === "event_alert") {
    const ev = SentryEvent.parse(resource === "error" ? env.data.error : env.data.event);
    // events carry the numeric project id; the slug is only in their API url
    return inProject(cfg.project, ev.project, ev.url?.match(/\/projects\/[^/]+\/([^/]+)\//)?.[1]) ? [fromEvent(ev, resource)] : [];
  }
  if (resource === "issue") {
    const i = SentryIssue.parse(env.data.issue);
    if (!inProject(cfg.project, i.project?.id, i.project?.slug)) return [];
    const url = i.web_url ?? i.permalink ?? null;
    if (env.action === "created") {
      return [{
        source: "sentry", kind: "error", externalId: `issue:${i.id}:created`, fingerprint: `sentry:${i.id}`,
        title: i.title, message: i.metadata?.value ? `${i.metadata.type ?? "Error"}: ${i.metadata.value}` : i.title,
        level: i.level ?? "error", occurredAt: time(i.firstSeen) ?? new Date(), culprit: i.culprit ?? null, url,
        payload: { sentry_issue_id: i.id, short_id: i.shortId ?? null },
      }];
    }
    const reqId = headers.get("request-id") ?? `${i.lastSeen ?? Date.now()}`;
    return [{
      source: "sentry", kind: "issue_state", externalId: `issue:${i.id}:${env.action}:${reqId}`, fingerprint: `sentry:${i.id}`,
      title: `Sentry marked issue ${env.action}${i.substatus ? ` (${i.substatus})` : ""}`, message: i.title, occurredAt: new Date(), url,
      // "unresolved" alone can be a person clicking a button; these two mean new errors
      recurrence: env.action === "unresolved" && ["regressed", "escalating"].includes(i.substatus ?? ""),
      lastSeen: time(i.lastSeen),
      payload: { sentry_issue_id: i.id, action: env.action, substatus: i.substatus ?? null, last_seen: i.lastSeen ?? null },
    }];
  }
  return [];
}

/** When Sentry last saw this issue, whatever the webhooks delivered (needs auth token with event:read). */
export async function fetchSentryLastSeen(fetchImpl: Fetch, cfg: { baseUrl?: string | null; org: string; token: string }, sentryIssueId: string) {
  await assertProviderUrl(cfg.baseUrl);
  const base = (cfg.baseUrl || "https://sentry.io").replace(/\/$/, "");
  const i = await httpJson<{ lastSeen?: string | null }>(fetchImpl, `${base}/api/0/organizations/${encodeURIComponent(cfg.org)}/issues/${encodeURIComponent(sentryIssueId)}/`, {
    headers: { authorization: `Bearer ${cfg.token}` },
  });
  return time(i.lastSeen);
}

/** Pull the latest event of a Sentry issue for a full stack trace (needs auth token with event:read). */
export async function fetchLatestSentryEvent(
  fetchImpl: Fetch,
  cfg: { baseUrl?: string | null; org: string; token: string },
  sentryIssueId: string,
): Promise<{ stack: StackFrame[] | null; message: string | null }> {
  await assertProviderUrl(cfg.baseUrl);
  const base = (cfg.baseUrl || "https://sentry.io").replace(/\/$/, "");
  const ev = await httpJson<{ entries?: Array<{ type: string; data: { values?: z.infer<typeof Exception>[] } }>; message?: string; title?: string }>(
    fetchImpl,
    `${base}/api/0/organizations/${encodeURIComponent(cfg.org)}/issues/${encodeURIComponent(sentryIssueId)}/events/latest/`,
    { headers: { authorization: `Bearer ${cfg.token}` } },
  );
  const exc = ev.entries?.find((e) => e.type === "exception");
  const values = exc?.data.values ?? null;
  const last = values?.at(-1);
  return { stack: stackFromException(values), message: last?.value ? `${last.type ?? "Error"}: ${last.value}` : (ev.message ?? null) };
}

/** Reads one issue: the same permission (event:read) that stack traces and verification need. */
export async function testSentry(fetchImpl: Fetch, cfg: { baseUrl?: string | null; org: string; token: string; project?: string | null }) {
  await assertProviderUrl(cfg.baseUrl);
  const base = (cfg.baseUrl || "https://sentry.io").replace(/\/$/, "");
  const q = new URLSearchParams({ limit: "1", ...(cfg.project && { project: cfg.project }) });
  await httpJson(fetchImpl, `${base}/api/0/organizations/${encodeURIComponent(cfg.org)}/issues/?${q}`, { headers: { authorization: `Bearer ${cfg.token}` } });
  return `Sentry issues of "${cfg.project ?? cfg.org}" are readable`;
}
