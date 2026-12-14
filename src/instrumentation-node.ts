import { subscribe } from "node:diagnostics_channel";
import { trustedProxyHops } from "./lib/proxy-hops";
import { loop } from "./worker/runner";

export function start() {
  if (!trustedProxyHops()) {
    // Next.js keeps an X-Forwarded-For sent by the client. With no proxy to overwrite it, that would let anyone pick their IP.
    subscribe("http.server.request.start", (m) => {
      delete (m as { request: { headers: Record<string, unknown> } }).request.headers["x-forwarded-for"];
    });
  }

  // With PGlite (single-process DB) or UPTIME_INLINE_WORKER=true the job worker runs inside the web process.
  // With Postgres, run `npm run worker` separately.
  const inline = process.env.UPTIME_INLINE_WORKER === "true" || (!process.env.DATABASE_URL && process.env.UPTIME_INLINE_WORKER !== "false");
  if (!inline) return;
  const g = globalThis as unknown as { __uptimeWorker?: boolean };
  if (g.__uptimeWorker) return;
  g.__uptimeWorker = true;
  void loop(new AbortController().signal);
}
