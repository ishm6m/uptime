import { createHmac } from "node:crypto";
import { z } from "zod";
import { safeEqual } from "../crypto";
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

function fromEvent(ev: z.infer<typeof SentryEvent>): NormalizedEvent {
  const ex = ev.exception?.values?.at(-1);
  const ts = ev.datetime ?? (typeof ev.timestamp === "number" ? new Date(ev.timestamp * 1000).toISOString() : ev.timestamp);
  return {
    source: "sentry",
    kind: "error",
    externalId: `event:${ev.event_id}`,
    fingerprint: `sentry:${ev.issue_id}`,
    title: ev.title,
    message: ex?.value ? `${ex.type ?? "Error"}: ${ex.value}` : (ev.message ?? ev.title),
    level: ev.level ?? "error",
    environment: ev.environment ?? null,
    occurredAt: ts ? new Date(ts) : new Date(),
    culprit: ev.culprit ?? null,
    stack: stackFromException(ev.exception?.values),
    url: ev.web_url ?? null,
    payload: { release: ev.release ?? null, request: ev.request ? { url: ev.request.url ?? null, method: ev.request.method ?? null } : null, sentry_issue_id: ev.issue_id },
  };
}

/** Sentry-Hook-Resource → normalized events. Unknown resources return [] (acknowledged, ignored). */
export function normalizeSentry(body: unknown, headers: Headers): NormalizedEvent[] {
  const resource = headers.get("sentry-hook-resource");
  const env = Envelope.parse(body);
  if (resource === "error") return [fromEvent(SentryEvent.parse(env.data.error))];
  if (resource === "event_alert") return [fromEvent(SentryEvent.parse(env.data.event))];
  if (resource === "issue") {
    const i = SentryIssue.parse(env.data.issue);
    const url = i.web_url ?? i.permalink ?? null;
    if (env.action === "created") {
      return [{
        source: "sentry", kind: "error", externalId: `issue:${i.id}:created`, fingerprint: `sentry:${i.id}`,
        title: i.title, message: i.metadata?.value ? `${i.metadata.type ?? "Error"}: ${i.metadata.value}` : i.title,
        level: i.level ?? "error", occurredAt: new Date(i.firstSeen ?? Date.now()), culprit: i.culprit ?? null, url,
        payload: { sentry_issue_id: i.id, short_id: i.shortId ?? null },
      }];
    }
    const reqId = headers.get("request-id") ?? `${i.lastSeen ?? Date.now()}`;
    return [{
      source: "sentry", kind: "issue_state", externalId: `issue:${i.id}:${env.action}:${reqId}`, fingerprint: `sentry:${i.id}`,
      title: `Sentry marked issue ${env.action}`, message: i.title, occurredAt: new Date(), url,
      payload: { sentry_issue_id: i.id, action: env.action },
    }];
  }
  return [];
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

export async function testSentry(fetchImpl: Fetch, cfg: { baseUrl?: string | null; org: string; token: string }) {
  await assertProviderUrl(cfg.baseUrl);
  const base = (cfg.baseUrl || "https://sentry.io").replace(/\/$/, "");
  await httpJson(fetchImpl, `${base}/api/0/organizations/${encodeURIComponent(cfg.org)}/`, { headers: { authorization: `Bearer ${cfg.token}` } });
  return `Authenticated to Sentry organization "${cfg.org}"`;
}
