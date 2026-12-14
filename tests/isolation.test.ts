import { beforeAll, describe, expect, it } from "vitest";
import { withWorkspace, type Db } from "@/lib/db";
import { freshDb } from "./helpers";

let d: Db;
let a: string, b: string;

beforeAll(async () => {
  d = await freshDb();
  [{ id: a }, { id: b }] = await d.query<{ id: string }>(`INSERT INTO workspaces(name) VALUES ('A'),('B') RETURNING id`);
  await d.query(`INSERT INTO projects(workspace_id, name) VALUES ($1,'a-app'),($2,'b-app')`, [a, b]);
});

describe("workspace isolation (RLS)", () => {
  it("only sees its own rows", async () => {
    const rows = await withWorkspace(a, (tx) => tx.query<{ name: string }>(`SELECT name FROM projects`));
    expect(rows.map((r) => r.name)).toEqual(["a-app"]);
  });

  it("ignores explicit filters for another workspace", async () => {
    const rows = await withWorkspace(a, (tx) => tx.query(`SELECT * FROM projects WHERE workspace_id = $1`, [b]));
    expect(rows).toHaveLength(0);
  });

  it("cannot insert into another workspace", async () => {
    await expect(
      withWorkspace(a, (tx) => tx.query(`INSERT INTO projects(workspace_id, name) VALUES ($1,'evil')`, [b])),
    ).rejects.toThrow(/row-level security/);
  });

  it("cannot update or delete another workspace's rows", async () => {
    await withWorkspace(a, async (tx) => {
      expect(await tx.query(`UPDATE projects SET name='x' WHERE workspace_id=$1 RETURNING id`, [b])).toHaveLength(0);
      expect(await tx.query(`DELETE FROM projects WHERE workspace_id=$1 RETURNING id`, [b])).toHaveLength(0);
    });
  });

  it("cannot read password hashes", async () => {
    await d.query(`INSERT INTO users(email, password_hash) VALUES ('x@example.com','secret')`);
    await expect(withWorkspace(a, (tx) => tx.query(`SELECT password_hash FROM users`))).rejects.toThrow(/permission denied/);
  });

  it("sees nothing when no workspace is bound", async () => {
    const rows = await d.transaction(async (tx) => {
      await tx.query(`SET LOCAL ROLE uptime_app`);
      return tx.query(`SELECT * FROM projects`);
    });
    expect(rows).toHaveLength(0);
  });
});

describe("user directory isolation", () => {
  it("tenants only see users who are members of their workspace", async () => {
    const [{ id: u1 }] = await d.query<{ id: string }>(`INSERT INTO users(email, password_hash) VALUES ('member-a@example.com','h') RETURNING id`);
    await d.query(`INSERT INTO users(email, password_hash) VALUES ('stranger@example.com','h')`);
    await d.query(`INSERT INTO workspace_members(workspace_id, user_id, role) VALUES ($1,$2,'owner')`, [a, u1]);
    const rows = await withWorkspace(a, (tx) => tx.query<{ email: string }>(`SELECT email FROM users`));
    expect(rows.map((r) => r.email)).toEqual(["member-a@example.com"]);
  });
});
