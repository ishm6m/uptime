import { asSystem, type Sql } from "./db";

export type JobKind = "diagnose_issue" | "run_check" | "verify_issue" | "sync_vercel" | "fetch_sentry_event" | "prune_events";
export type Job = {
  id: string;
  kind: JobKind;
  workspace_id: string | null;
  payload: Record<string, unknown>;
  attempts: number;
  max_attempts: number;
};

/** Enqueue inside the caller's transaction (tenant or system). Duplicate pending dedupe keys are ignored. */
export async function enqueue(
  sql: Sql,
  job: { kind: JobKind; workspaceId: string | null; payload: Record<string, unknown>; runAt?: Date; dedupeKey?: string; maxAttempts?: number },
) {
  await sql.query(
    `INSERT INTO jobs(kind, workspace_id, payload, run_at, dedupe_key, max_attempts)
     VALUES ($1,$2,$3,coalesce($4::timestamptz, now()),$5,$6)
     ON CONFLICT (dedupe_key) WHERE status IN ('queued','running') DO NOTHING`,
    [job.kind, job.workspaceId, JSON.stringify(job.payload), job.runAt ?? null, job.dedupeKey ?? null, job.maxAttempts ?? 5],
  );
}

/** Claim one due job. Safe across many workers (SKIP LOCKED). Also recovers jobs whose worker died (lock expired). */
export async function claim(kinds?: JobKind[]): Promise<Job | null> {
  const [job] = await asSystem((sql) =>
    sql.query<Job>(
      `UPDATE jobs SET status='running', attempts = attempts + 1, locked_until = now() + interval '5 minutes'
       WHERE id = (
         SELECT id FROM jobs
         WHERE ((status='queued' AND run_at <= now()) OR (status='running' AND locked_until < now() AND attempts < max_attempts))
           AND ($1::text[] IS NULL OR kind = ANY($1))
         ORDER BY run_at FOR UPDATE SKIP LOCKED LIMIT 1)
       RETURNING id, kind, workspace_id, payload, attempts, max_attempts`,
      [kinds ?? null],
    ),
  );
  return job ?? null;
}

/** A running job keeps its lock for as long as its worker lives, so a slow model call is never run twice. */
export async function extendLock(id: string) {
  await asSystem((sql) => sql.query(`UPDATE jobs SET locked_until = now() + interval '5 minutes' WHERE id=$1 AND status='running'`, [id]));
}

/** Jobs whose worker died during the last attempt. Returned so the caller can record that they gave up. */
export async function reapExpired() {
  return asSystem((sql) =>
    sql.query<Job>(
      `UPDATE jobs SET status='dead', last_error='The worker stopped during the last attempt', locked_until=NULL, finished_at=now()
       WHERE status='running' AND locked_until < now() AND attempts >= max_attempts RETURNING id, kind, workspace_id, payload, attempts, max_attempts`,
    ),
  );
}

export async function complete(id: string) {
  await asSystem((sql) => sql.query(`UPDATE jobs SET status='done', finished_at=now(), locked_until=NULL WHERE id=$1`, [id]));
}

/** Backoff 30s·2^attempts; dead-letter after max_attempts. `retryAt` overrides (e.g. provider Retry-After). */
export async function fail(job: Job, err: unknown, retryAt?: Date) {
  const msg = err instanceof Error ? err.message : String(err);
  const dead = job.attempts >= job.max_attempts;
  await asSystem((sql) =>
    sql.query(
      `UPDATE jobs SET status = $2, last_error = $3, locked_until = NULL,
         run_at = coalesce($4::timestamptz, now() + make_interval(secs => 30 * power(2, attempts))),
         finished_at = CASE WHEN $2 = 'dead' THEN now() END
       WHERE id = $1`,
      [job.id, dead ? "dead" : "queued", msg.slice(0, 2000), retryAt ?? null],
    ),
  );
  return dead;
}

/** Error type a handler can throw to request a specific retry time. */
export class RetryLater extends Error {
  constructor(
    message: string,
    public at: Date,
  ) {
    super(message);
  }
}
