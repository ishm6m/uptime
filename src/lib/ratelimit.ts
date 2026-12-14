import { asSystem } from "./db";

/**
 * Fixed-window counter in Postgres. Returns false when the limit is exceeded.
 * shortcut: fixed windows allow up to 2x burst at a boundary; switch to sliding window if abused.
 */
export async function hit(key: string, limit: number, windowSeconds: number): Promise<boolean> {
  const [row] = await asSystem((sql) =>
    sql.query<{ count: number }>(
      `INSERT INTO rate_limits(key, window_start, count) VALUES ($1, now(), 1)
       ON CONFLICT (key) DO UPDATE SET
         count = CASE WHEN rate_limits.window_start < now() - make_interval(secs => $2) THEN 1 ELSE rate_limits.count + 1 END,
         window_start = CASE WHEN rate_limits.window_start < now() - make_interval(secs => $2) THEN now() ELSE rate_limits.window_start END
       RETURNING count`,
      [key, windowSeconds],
    ),
  );
  return row.count <= limit;
}
