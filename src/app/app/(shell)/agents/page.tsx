import { CodeBlock } from "@/components/client";
import { CreateTokenForm, RevokeTokenForm } from "@/components/settings-forms";
import { ago, Empty, Panel } from "@/components/ui";
import { publicUrl } from "@/lib/integrations/http";
import { requireWorkspace } from "@/lib/session";
import { listApiTokens } from "@/lib/workspaces";

export const metadata = { title: "Coding agents (MCP)" };

const TOOLS: Array<[string, string]> = [
  ["list_projects", "Projects in the workspace with health"],
  ["get_project_health", "Health, open issues, checks and last deploy for one project"],
  ["list_open_issues", "Active issues, most severe first"],
  ["get_issue_details", "Error, stack, timeline, diagnosis and evidence ids"],
  ["get_deployment_history", "Recent deployments and the issues that followed them"],
  ["get_fix_packet", "Markdown brief for fixing one issue"],
  ["create_investigation", "Record a question or notes against an issue"],
  ["report_fix_result", "Report a fix; Uptime then looks for evidence in production that it worked"],
];

export default async function Agents() {
  const { ctx } = await requireWorkspace();
  const tokens = await listApiTokens(ctx);
  const url = `${publicUrl()}/api/mcp`;
  const admin = ctx.role !== "member";
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Connect a coding agent</h1>
          <p className="sub">Claude Code, Codex and other MCP clients can read issues and fix packets, and report fixes back. They cannot change settings or see credentials.</p>
        </div>
      </div>

      <Panel title="1. Create a workspace token" pad>
        <div className="stack">
          {admin ? <CreateTokenForm /> : <p className="muted">Ask a workspace admin to create a token.</p>}
          <p className="hint">Tokens act with member rights in this workspace only. Uptime stores a hash; the token is shown once.</p>
        </div>
      </Panel>

      <Panel title="2. Add the server to your agent" pad>
        <div className="stack" style={{ ["--gap" as string]: "18px" }}>
          <div className="stack" style={{ ["--gap" as string]: "8px" }}>
            <span className="eyebrow">Claude Code</span>
            <CodeBlock code={`export UPTIME_TOKEN=upt_…   # the token from step 1\nclaude mcp add --transport http uptime ${url} --header "Authorization: Bearer $UPTIME_TOKEN"`} />
          </div>
          <div className="stack" style={{ ["--gap" as string]: "8px" }}>
            <span className="eyebrow">Project .mcp.json (Claude Code and other clients)</span>
            <CodeBlock code={JSON.stringify({ mcpServers: { uptime: { type: "http", url, headers: { Authorization: "Bearer ${UPTIME_TOKEN}" } } } }, null, 2)} />
          </div>
          <div className="stack" style={{ ["--gap" as string]: "8px" }}>
            <span className="eyebrow">Codex (~/.codex/config.toml)</span>
            <CodeBlock code={`[mcp_servers.uptime]\nurl = "${url}"\nbearer_token_env_var = "UPTIME_TOKEN"`} />
          </div>
          <div className="stack" style={{ ["--gap" as string]: "8px" }}>
            <span className="eyebrow">Check it works</span>
            <CodeBlock
              code={`curl -s ${url} -H "Authorization: Bearer $UPTIME_TOKEN" \\\n  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \\\n  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_projects","arguments":{}}}'`}
            />
          </div>
          <p className="small muted">Then ask your agent: “Use Uptime to find the most important production issue, get its fix packet, fix it, and report the result.”</p>
        </div>
      </Panel>

      <div className="grid-even">
        <Panel title="Tokens">
          {tokens.length ? (
            <div className="list">
              {tokens.map((t) => (
                <div key={t.id} className="item">
                  <div style={{ minWidth: 0 }}>
                    <div className="row">
                      <span className="item-title truncate">{t.name}</span>
                      {t.revoked_at && <span className="badge badge-outline">Revoked</span>}
                    </div>
                    <div className="item-meta">
                      <span className="mono">{t.prefix}…</span>
                      <span>created {ago(t.created_at)}</span>
                      <span>{t.last_used_at ? `used ${ago(t.last_used_at)}` : "never used"}</span>
                    </div>
                  </div>
                  {admin && !t.revoked_at && <RevokeTokenForm id={t.id} />}
                </div>
              ))}
            </div>
          ) : (
            <Empty title="No tokens yet" />
          )}
        </Panel>
        <Panel title="Tools">
          <div className="list">
            {TOOLS.map(([n, d]) => (
              <div key={n} className="item" style={{ ["--cols" as string]: "1fr" }}>
                <div>
                  <div className="mono" style={{ color: "var(--fg)" }}>{n}</div>
                  <div className="small muted">{d}</div>
                </div>
              </div>
            ))}
          </div>
        </Panel>
      </div>
    </div>
  );
}
