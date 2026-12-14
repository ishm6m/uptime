/** Error from an external API, carrying what the job runner needs to decide on retry. */
export class ProviderError extends Error {
  constructor(
    message: string,
    public status: number,
    public retryAfter?: Date,
  ) {
    super(message);
  }
  get retryable() {
    return this.status === 429 || this.status >= 500 || this.status === 0;
  }
}

export type Fetch = typeof fetch;

export const publicUrl = () => (process.env.UPTIME_PUBLIC_URL ?? "http://localhost:3000").replace(/\/$/, "");

/** Body text up to `max` bytes. Stops reading there, so an oversized body never fills memory. */
export async function readText(body: ReadableStream<Uint8Array> | null, max: number): Promise<{ text: string; truncated: boolean }> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  // async-iterable in Node; the DOM types do not know that
  for await (const chunk of (body ?? []) as unknown as AsyncIterable<Uint8Array>) {
    chunks.push(chunk);
    size += chunk.length;
    if (size > max) break;
  }
  return { text: Buffer.concat(chunks).subarray(0, max).toString("utf8"), truncated: size > max };
}

export async function httpJson<T>(fetchImpl: Fetch, url: string, init: RequestInit & { timeoutMs?: number } = {}): Promise<T> {
  let res: Response;
  try {
    // Only GitHub redirects (renamed repositories). Elsewhere a redirect could lead a user-configured URL to a private address.
    const redirect = new URL(url).origin === "https://api.github.com" ? "follow" : "error";
    res = await fetchImpl(url, { redirect, ...init, signal: init.signal ?? AbortSignal.timeout(init.timeoutMs ?? 15000) });
  } catch (e) {
    throw new ProviderError(`Could not reach ${new URL(url).host}: ${e instanceof Error ? e.message : e}`, 0);
  }
  if (!res.ok) {
    const ra = res.headers.get("retry-after");
    const retryAfter = ra ? new Date(Date.now() + (Number(ra) ? Number(ra) * 1000 : Math.max(0, Date.parse(ra) - Date.now()))) : undefined;
    let detail = "";
    try {
      detail = await res.text();
      // providers wrap the useful sentence in JSON
      const j = JSON.parse(detail) as { error?: { message?: unknown }; message?: unknown; detail?: unknown };
      detail = [j.error?.message, j.error, j.message, j.detail].find((m): m is string => typeof m === "string") ?? detail;
    } catch {}
    throw new ProviderError(`${new URL(url).host} responded ${res.status}${detail ? `: ${detail.slice(0, 300)}` : ""}`, res.status, retryAfter);
  }
  return (await res.json()) as T;
}
