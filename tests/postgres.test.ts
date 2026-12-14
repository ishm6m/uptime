import { beforeAll, describe, expect, it } from "vitest";
import { asSystem, db } from "@/lib/db";
import { ingest } from "@/lib/ingest";
import { claim, enqueue } from "@/lib/jobs";
import { freshDb, setup } from "./helpers";

// PGlite has one connection and runs transactions one after another, so these tests could only pass there, never fail.
const real = Boolean(process.env.TEST_DATABASE_URL) && process.env.DATABASE_POOL_SIZE !== "1";

describe.skipIf(!real)("concurrency (needs a real PostgreSQL: TEST_DATABASE_URL)", () => {
  let s: Awaited<ReturnType<typeof setup>>;
  const event = (n: string, fp: string) => ({ source: "sentry", kind: "error" as const, externalId: `event:${n}`, fingerprint: `sentry:${fp}`, title: "Error: race", occurredAt: new Date() });
  const rows = (fp: string) => asSystem((sql) => sql.query<{ id: string; occurrences: number }>(`SELECT id, occurrences FROM issues WHERE project_id=$1 AND fingerprint=$2`, [s.projectId, `sentry:${fp}`]));
  const target = () => ({ workspaceId: s.ws.id, projectId: s.projectId });
  beforeAll(async () => {
    await freshDb();
    s = await setup("PG");
  });

  it("really runs transactions at the same time", async () => {
    const d = await db();
    expect(d.kind).toBe("pg");
    let open = 0, most = 0;
    await Promise.all([1, 2].map(() => d.transaction(async (t) => {
      most = Math.max(most, ++open);
      await t.query(`SELECT pg_sleep(0.2)`);
      open--;
    })));
    expect(most).toBe(2);
  });

  it("an event that meets an uncommitted new issue is counted, not lost", async () => {
    const d = await db();
    let second!: Promise<unknown>;
    await d.transaction(async (t) => {
      await t.query(`INSERT INTO issues(workspace_id, project_id, fingerprint, source, title, first_seen, last_seen) VALUES ($1,$2,'sentry:held','sentry','Error: race',now(),now())`, [s.ws.id, s.projectId]);
      second = ingest(target(), [event("held-2", "held")]);
      second.catch(() => {});
      // wait until the second transaction is blocked by this one
      await expect.poll(async () => (await d.query(`SELECT 1 FROM pg_stat_activity WHERE wait_event_type='Lock' AND query LIKE '%INSERT INTO issues%' AND pid <> pg_backend_pid()`)).length, { timeout: 5000 }).toBeGreaterThan(0);
    });
    await expect(second).resolves.toMatchObject([{ duplicate: false, issueCreated: false }]);
    expect(await rows("held")).toMatchObject([{ occurrences: 2 }]);
  });

  it("40 simultaneous first events make one issue with 40 occurrences and one diagnosis", async () => {
    const r = await Promise.all(Array.from({ length: 40 }, (_, n) => ingest(target(), [event(`burst-${n}`, "burst")])));
    expect(r.flat().filter((x) => x.issueCreated)).toHaveLength(1);
    const [i, ...more] = await rows("burst");
    expect(more).toEqual([]);
    expect(i.occurrences).toBe(40);
    expect(await asSystem((sql) => sql.query(`SELECT 1 FROM jobs WHERE dedupe_key=$1`, [`diagnose:${i.id}`]))).toHaveLength(1);
  });

  it("the same event delivered 10 times at once is stored once", async () => {
    const r = await Promise.all(Array.from({ length: 10 }, () => ingest(target(), [event("same", "same")])));
    expect(r.flat().filter((x) => !x.duplicate)).toHaveLength(1);
    expect(await rows("same")).toMatchObject([{ occurrences: 1 }]);
  });

  it("two workers never claim the same job", async () => {
    await asSystem((sql) => sql.query(`DELETE FROM jobs`));
    for (let n = 0; n < 5; n++) await asSystem((sql) => enqueue(sql, { kind: "prune_events", workspaceId: null, payload: { n } }));
    const ids = (await Promise.all(Array.from({ length: 10 }, () => claim()))).filter(Boolean).map((j) => j!.id);
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids).toHaveLength(5);
  });
});
