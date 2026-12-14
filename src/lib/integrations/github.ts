import { httpJson, type Fetch } from "./http";

export const API = "https://api.github.com";
export const headers = (token: string) => ({
  authorization: `Bearer ${token}`,
  accept: "application/vnd.github+json",
  "x-github-api-version": "2022-11-28",
  "user-agent": "uptime-maintenance",
});

export type Commit = { sha: string; message: string; author: string | null; date: string | null; url: string };

export async function testGithub(fetchImpl: Fetch, token: string, repo: string) {
  const r = await httpJson<{ full_name: string; private: boolean; default_branch: string; permissions?: Record<string, boolean> }>(fetchImpl, `${API}/repos/${repo}`, { headers: headers(token) });
  return { fullName: r.full_name, private: r.private, defaultBranch: r.default_branch };
}

export async function recentCommits(fetchImpl: Fetch, token: string, repo: string, opts: { sha?: string; perPage?: number } = {}): Promise<Commit[]> {
  const q = new URLSearchParams({ per_page: String(opts.perPage ?? 10) });
  if (opts.sha) q.set("sha", opts.sha);
  const rows = await httpJson<Array<{ sha: string; html_url: string; commit: { message: string; author?: { name?: string; date?: string } } }>>(
    fetchImpl, `${API}/repos/${repo}/commits?${q}`, { headers: headers(token) },
  );
  return rows.map((c) => ({ sha: c.sha, message: c.commit.message.slice(0, 500), author: c.commit.author?.name ?? null, date: c.commit.author?.date ?? null, url: c.html_url }));
}

/** Requires Issues: write on the fine-grained token. Only called from an explicit user action. */
export async function createGithubIssue(fetchImpl: Fetch, token: string, repo: string, issue: { title: string; body: string }) {
  const r = await httpJson<{ html_url: string; number: number }>(fetchImpl, `${API}/repos/${repo}/issues`, {
    method: "POST",
    headers: { ...headers(token), "content-type": "application/json" },
    body: JSON.stringify({ title: issue.title.slice(0, 250), body: issue.body.slice(0, 60000) }),
  });
  return { url: r.html_url, number: r.number };
}
