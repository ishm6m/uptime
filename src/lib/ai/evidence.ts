import { withWorkspace } from "../db";
import type { Issue } from "../issues";
import type { Fetch } from "../integrations/http";
import { recentCommits } from "../integrations/github";
import { githubAccess } from "../integrations";
import { redactDeep } from "./redact";

export type EvidenceItem = { id: string; type: "issue" | "stack" | "event" | "deployment" | "commit" | "similar_issue" | "check" | "fix" | "correlation"; data: Record<string, unknown> };
export type Evidence = { items: EvidenceItem[]; deployCorrelated: boolean; hasStack: boolean; eventCount: number; missing: string[] };

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString() : null);
const cap = (s: string | null | undefined, n: number) => (s ? (s.length > n ? s.slice(0, n) + "…" : s) : null);

/**
 * Deterministic evidence for one issue: only whitelisted columns, hard size limits, redacted.
 * `fetchImpl` null: stored data only, no request to GitHub.
 * Each item gets an id (I1, S1, E1, D1, C1, H1, K1, F1) the model must cite.
 */
export async function buildIssueEvidence(workspaceId: string, issueId: string, fetchImpl: Fetch | null = fetch): Promise<Evidence> {
  const missing: string[] = [];
  const data = await withWorkspace(workspaceId, async (sql) => {
    const [issue] = await sql.query<Issue & { project_name: string; production_url: string | null; repo_full_name: string | null }>(
      `SELECT i.*, p.name AS project_name, p.production_url, p.repo_full_name FROM issues i JOIN projects p ON p.id=i.project_id WHERE i.id=$1`,
      [issueId],
    );
    if (!issue) return null;
    const events = await sql.query<{ title: string; message: string | null; occurred_at: Date; environment: string | null; payload: Record<string, unknown> }>(
      `SELECT title, message, occurred_at, environment, payload FROM events WHERE issue_id=$1 AND kind='error' ORDER BY occurred_at DESC LIMIT 5`,
      [issueId],
    );
    const deployments = await sql.query<{ id: string; status: string; commit_sha: string | null; commit_message: string | null; branch: string | null; environment: string; created_at: Date; ready_at: Date | null }>(
      `(SELECT id, status, commit_sha, commit_message, branch, environment, created_at, ready_at FROM deployments
          WHERE project_id=$1 AND created_at BETWEEN $2::timestamptz - interval '24 hours' AND $2::timestamptz + interval '1 hour')
       UNION
       (SELECT id, status, commit_sha, commit_message, branch, environment, created_at, ready_at FROM deployments WHERE project_id=$1 ORDER BY created_at DESC LIMIT 3)
       ORDER BY created_at DESC LIMIT 10`,
      [issue.project_id, issue.first_seen],
    );
    const similar = await sql.query<{ title: string; status: string; resolution: string | null; occurrences: number; last_seen: Date }>(
      `SELECT title, status, resolution, occurrences, last_seen FROM issues
       WHERE project_id=$1 AND id<>$2 AND (culprit = $3 OR split_part(title, ':', 1) = split_part($4, ':', 1)) ORDER BY last_seen DESC LIMIT 5`,
      [issue.project_id, issueId, issue.culprit ?? "", issue.title],
    );
    const checks = await sql.query<{ url: string; ok: boolean; status_code: number | null; latency_ms: number | null; error: string | null; created_at: Date }>(
      `SELECT c.url, r.ok, r.status_code, r.latency_ms, r.error, r.created_at FROM check_results r JOIN checks c ON c.id=r.check_id
       WHERE c.project_id=$1 ORDER BY r.created_at DESC LIMIT 5`,
      [issue.project_id],
    );
    const fixes = await sql.query<{ summary: string; commit_sha: string | null; deployed: boolean; created_at: Date }>(
      `SELECT summary, commit_sha, deployed, created_at FROM fix_reports WHERE issue_id=$1 ORDER BY created_at DESC LIMIT 5`,
      [issueId],
    );
    return { issue, events, deployments, similar, checks, fixes };
  });
  if (!data) throw new Error("Issue not found");
  const { issue, events, deployments, similar, checks, fixes } = data;

  const items: EvidenceItem[] = [];
  items.push({
    id: "I1",
    type: "issue",
    data: {
      title: issue.title, message: cap(issue.message, 2000), culprit: issue.culprit, level: issue.level, severity: issue.severity,
      status: issue.status, source: issue.source, environment: issue.environment, occurrences: issue.occurrences,
      first_seen: iso(issue.first_seen), last_seen: iso(issue.last_seen), project: issue.project_name, production_url: issue.production_url,
    },
  });

  const stack = (issue.stack ?? []) as Array<{ filename?: string | null; function?: string | null; lineno?: number | null; in_app?: boolean | null }>;
  if (stack.length) {
    // most relevant last frames, in-app first
    const frames = [...stack].reverse().sort((a, b) => Number(b.in_app === true) - Number(a.in_app === true)).slice(0, 40);
    items.push({ id: "S1", type: "stack", data: { frames: frames.map((f) => `${f.function ?? "?"} (${f.filename ?? "?"}:${f.lineno ?? "?"})${f.in_app ? " [app]" : ""}`) } });
  } else missing.push("Stack trace (not provided by the source, or Sentry auth token not configured)");

  events.forEach((e, i) => items.push({ id: `E${i + 1}`, type: "event", data: { at: iso(e.occurred_at), message: cap(e.message ?? e.title, 1500), environment: e.environment, context: e.payload && JSON.stringify(e.payload).length <= 1500 ? e.payload : null } }));

  // deterministic correlation: first seen within 2h after a ready production deploy
  const firstSeen = new Date(issue.first_seen).getTime();
  const correlated = deployments.find((d) => d.environment === "production" && d.status === "ready" && d.ready_at && firstSeen - new Date(d.ready_at).getTime() >= 0 && firstSeen - new Date(d.ready_at).getTime() <= 2 * 3600e3);
  deployments.forEach((d, i) =>
    items.push({ id: `D${i + 1}`, type: "deployment", data: { status: d.status, environment: d.environment, commit: d.commit_sha?.slice(0, 12) ?? null, commit_message: cap(d.commit_message, 300), branch: d.branch, created_at: iso(d.created_at), ready_at: iso(d.ready_at), is_suspect: d.id === correlated?.id } }),
  );
  if (!deployments.length) missing.push("Deployment history (connect Vercel)");
  items.push({
    id: "K0",
    type: "correlation",
    data: correlated
      ? { finding: `Issue first appeared ${Math.round((firstSeen - new Date(correlated.ready_at!).getTime()) / 60000)} minutes after a production deployment became ready.`, computed_by: "uptime" }
      : { finding: "No production deployment became ready in the 2 hours before this issue first appeared.", computed_by: "uptime" },
  });

  // commits for the suspect deployment, if GitHub is connected
  if (fetchImpl && correlated?.commit_sha) {
    try {
      const gh = await githubAccess(workspaceId, issue.project_id, fetchImpl);
      if (gh) {
        const commits = await recentCommits(fetchImpl, gh.token, gh.repo, { sha: correlated.commit_sha, perPage: 10 });
        commits.forEach((c, i) => items.push({ id: `C${i + 1}`, type: "commit", data: { sha: c.sha.slice(0, 12), message: cap(c.message, 300), date: c.date } }));
      } else missing.push("Commit details (connect GitHub)");
    } catch {
      missing.push("Commit history (GitHub request failed)");
    }
  }

  similar.forEach((s, i) => items.push({ id: `H${i + 1}`, type: "similar_issue", data: { title: s.title, status: s.status, resolution: s.resolution, occurrences: s.occurrences, last_seen: iso(s.last_seen) } }));
  checks.forEach((c, i) => items.push({ id: `K${i + 1}`, type: "check", data: { url: c.url, ok: c.ok, status_code: c.status_code, latency_ms: c.latency_ms, error: c.error, at: iso(c.created_at) } }));
  if (!checks.length) missing.push("Uptime check results (add an HTTP check)");
  fixes.forEach((f, i) => items.push({ id: `F${i + 1}`, type: "fix", data: { summary: cap(f.summary, 500), commit: f.commit_sha, deployed: f.deployed, at: iso(f.created_at) } }));

  return { items: redactDeep(items), deployCorrelated: Boolean(correlated), hasStack: stack.length > 0, eventCount: issue.occurrences, missing };
}
