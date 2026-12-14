import { beforeAll, describe, expect, it } from "vitest";
import { clearDemo, loadDemo } from "@/lib/demo";
import { listIssues } from "@/lib/issues";
import { listProjects, projectDeployments } from "@/lib/projects";
import { freshDb, setup } from "./helpers";

beforeAll(freshDb);

describe("demo data", () => {
  it("is labelled, goes through the real pipeline, is idempotent and removable", async () => {
    const s = await setup("Demo");
    const id = await loadDemo(s.ctx);
    expect(await loadDemo(s.ctx)).toBe(id);
    const p = (await listProjects(s.ctx)).find((x) => x.id === id)!;
    expect(p).toMatchObject({ is_demo: true, health: "degraded" });
    const issues = await listIssues(s.ctx, { projectId: id });
    expect(issues.every((i) => i.is_demo)).toBe(true);
    const checkout = issues.find((i) => i.fingerprint === "demo:checkout-undefined-items")!;
    expect(checkout.occurrences).toBe(14);
    expect(checkout.first_deployment_id).not.toBeNull(); // first seen 10 min after the b2 deploy
    const deps = await projectDeployments(s.ctx, id);
    expect(deps.map((d) => d.status)).toEqual(["error", "ready", "ready"]);
    expect(deps.find((d) => d.commit_sha === "9f3c2ab71d")!.new_issues).toBe(1);
    await clearDemo(s.ctx);
    expect((await listProjects(s.ctx)).some((x) => x.is_demo)).toBe(false);
  });
});
