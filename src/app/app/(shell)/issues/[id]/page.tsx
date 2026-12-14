import Link from "next/link";
import { CodeBlock, CopyButton } from "@/components/client";
import { AskBox } from "@/components/ask";
import { DiagnoseButton, GithubIssueForm, MarkDeployedButton, ReportFixForm, TransitionButtons } from "@/components/issue-actions";
import { ago, Demo, Empty, iso, IssueStatus, Panel, Severity, Verification } from "@/components/ui";
import { fixPacket, latestDiagnoses, type DiagnosisRow } from "@/lib/ai/diagnose";
import { resolveProvider } from "@/lib/ai/settings";
import { listIntegrations } from "@/lib/integrations";
import { fixStages, getIssue, issueTimeline } from "@/lib/issues";
import { requireWorkspaceOf } from "@/lib/session";
import { getWorkspace, tx } from "@/lib/workspaces";

export const metadata = { title: "Issue" };

const ACTIONS: Record<string, string[]> = {
  new: ["acknowledge", "investigate", "resolve_manual", "ignore"],
  open: ["investigate", "resolve_manual", "ignore"],
  investigating: ["resolve_manual", "ignore"],
  fix_in_progress: ["resolve_manual", "ignore"],
  reopened: ["acknowledge", "investigate", "resolve_manual", "ignore"],
  resolved: ["reopen"],
  ignored: ["unignore"],
};

export default async function IssuePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { ctx } = await requireWorkspaceOf("issues", id);
  const issue = await getIssue(ctx, id);
  const [timeline, diagnoses, packet, integrations, ws, deploy] = await Promise.all([
    issueTimeline(ctx, id),
    latestDiagnoses(ctx, id, 5),
    fixPacket(ctx, id),
    listIntegrations(ctx, issue.project_id),
    getWorkspace(ctx),
    issue.first_deployment_id
      ? tx(ctx, (sql) => sql.query<{ commit_sha: string | null; commit_message: string | null; created_at: Date; url: string | null }>(`SELECT commit_sha, commit_message, created_at, url FROM deployments WHERE id=$1`, [issue.first_deployment_id])).then((r) => r[0])
      : Promise.resolve(undefined),
  ]);
  const aiReady = ws.ai_enabled && Boolean(await resolveProvider(ctx.workspaceId));
  const dx = diagnoses.find((d) => d.status === "ok");
  const lastAttempt = diagnoses[0];
  const github = integrations.find((g) => g.kind === "github");
  const lastFix = timeline.fixes[0];
  const stages = fixStages(issue, {
    investigation: timeline.investigations.length ? "By a person or an agent" : dx ? "By AI only. Its hypotheses are not confirmed" : null,
    fix: lastFix ?? null,
  });

  return (
    <div className="page">
      <div className="stack" style={{ ["--gap" as string]: "10px" }}>
        <div className="crumbs">
          <Link href="/app">Overview</Link> <span>/</span>
          <Link href={`/app/projects/${issue.project_id}/issues`}>{issue.project_name}</Link> <span>/</span> <span>Issue</span>
        </div>
        <div className="row wrap" style={{ ["--gap" as string]: "10px" }}>
          <Severity s={issue.severity} />
          <IssueStatus status={issue.status} resolution={issue.resolution} />
          <Verification v={issue.verification} />
          <Demo on={issue.is_demo} />
        </div>
        <h1 style={{ overflowWrap: "anywhere" }}>{issue.title}</h1>
        <div className="item-meta">
          <span>{issue.occurrences} occurrence{issue.occurrences === 1 ? "" : "s"}</span>
          <span>first {ago(issue.first_seen)}</span>
          <span>last {ago(issue.last_seen)}</span>
          <span>{issue.source}</span>
          {issue.environment && <span>{issue.environment}</span>}
          {issue.external_url && (
            <a className="link" href={issue.external_url} target="_blank" rel="noreferrer noopener">
              Open in {issue.source === "sentry" ? "Sentry" : "source"}
            </a>
          )}
          {issue.github_issue_url && (
            <a className="link" href={issue.github_issue_url} target="_blank" rel="noreferrer noopener">
              GitHub issue
            </a>
          )}
        </div>
        <TransitionButtons id={id} actions={ACTIONS[issue.status] ?? []} />
      </div>

      {issue.verification_note && (
        <div className={`notice ${issue.verification === "passed" ? "notice-ok" : issue.verification === "failed" ? "notice-bad" : "notice-warn"}`}>
          {issue.verification === "pending" && issue.verify_after ? `Verifying until ${iso(issue.verify_after)} (${ago(issue.verify_after)}). ` : ""}
          {issue.verification_note}
        </div>
      )}

      <div className="grid-2">
        <div className="stack" style={{ ["--gap" as string]: "20px" }}>
          <Panel
            title={
              <span className="row">
                Diagnosis {dx && <span className="badge badge-outline">AI · {dx.provider_kind} {dx.model}</span>}
              </span>
            }
            action={aiReady ? <DiagnoseButton id={id} again={Boolean(dx)} /> : undefined}
          >
            <div className="panel-body">
              {dx && lastAttempt?.status === "failed" && <div className="notice notice-warn" style={{ marginBottom: 14 }}>The latest diagnosis failed: {lastAttempt.error ?? "unknown error"}. This is the one from {ago(dx.created_at)}.</div>}
              {dx?.output ? (
                <DiagnosisView d={dx} />
              ) : (
                <Empty title={lastAttempt?.status === "failed" ? "The last diagnosis failed" : "No diagnosis yet"}>
                  {lastAttempt?.status === "failed"
                    ? `${lastAttempt.error ?? "Unknown error"}. The evidence below is still accurate.`
                    : aiReady
                      ? "Diagnoses run automatically for new issues. Run one now, or work from the evidence below."
                      : "AI is off or no model is configured. Everything below is raw evidence from your integrations."}
                </Empty>
              )}
              {!aiReady && (
                <p className="small muted" style={{ marginTop: 8 }}>
                  <Link className="link" href="/app/settings/ai">Configure a model</Link>: OpenAI, Anthropic, Gemini, any OpenAI-compatible endpoint or local Ollama.
                </p>
              )}
            </div>
          </Panel>

          <Panel title="Error">
            <div className="panel-body stack">
              <pre className="code" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{issue.message ?? issue.title}</pre>
              {issue.culprit && (
                <div className="small muted">
                  Culprit: <span className="mono">{issue.culprit}</span>
                </div>
              )}
              {issue.stack?.length ? (
                <div className="stackframes">
                  {[...issue.stack].reverse().slice(0, 25).map((f, i) => (
                    <div key={i} className={f.in_app ? "app" : undefined}>
                      {f.function ?? "<anonymous>"} <span className="faint">{f.filename}{f.lineno ? `:${f.lineno}` : ""}</span>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="small faint">No stack trace in the evidence.</p>
              )}
            </div>
          </Panel>

          <Panel title="Fix packet" action={<CopyButton value={packet.markdown} label="Copy for Claude Code / Codex" className="btn btn-primary btn-sm" />}>
            <div className="panel-body stack">
              <p className="small muted">
                Paste into your coding agent, or let it fetch this with the MCP tool <span className="mono">get_fix_packet</span>. Built from the evidence; the diagnosis section is labelled as AI output.
              </p>
              <pre className="code" style={{ maxHeight: 320, whiteSpace: "pre-wrap" }}>{packet.markdown}</pre>
            </div>
          </Panel>

          <Panel title="Ask about this issue" pad>
            <AskBox projectId={issue.project_id} issueId={id} aiReady={aiReady} />
          </Panel>
        </div>

        <div className="stack" style={{ ["--gap" as string]: "20px" }}>
          <Panel title="Details" pad>
            <dl className="kv">
              <dt>First seen</dt>
              <dd>{iso(issue.first_seen)}</dd>
              <dt>Last seen</dt>
              <dd>{iso(issue.last_seen)}</dd>
              <dt>Deployment</dt>
              <dd>
                {deploy ? (
                  <>
                    <span className="mono">{deploy.commit_sha?.slice(0, 7) ?? "?"}</span> {deploy.commit_message ?? ""}
                    <div className="small" style={{ color: "var(--warn)" }}>
                      Deployed {ago(deploy.created_at)}, before the first occurrence
                    </div>
                  </>
                ) : (
                  <span className="muted">No deployment found shortly before it started</span>
                )}
              </dd>
              <dt>Fingerprint</dt>
              <dd className="mono small">{issue.fingerprint}</dd>
            </dl>
          </Panel>

          <Panel title="Fix &amp; verification">
            <div className="panel-body stack">
              <dl className="kv">
                {stages.map((s) => (
                  <div key={s.name} style={{ display: "contents" }}>
                    <dt>{s.name}</dt>
                    <dd>
                      <span className={`badge ${s.state === "done" ? "badge-ok" : s.state === "bad" ? "badge-bad" : "badge-outline"}`}>{s.state === "done" ? "Yes" : s.state === "bad" ? "No" : "Open"}</span>{" "}
                      <span className="small muted">{s.detail}</span>
                    </dd>
                  </div>
                ))}
              </dl>
              {lastFix ? (
                <div className="stack" style={{ ["--gap" as string]: "4px" }}>
                  <span className="eyebrow">Latest fix report · {ago(lastFix.created_at)}</span>
                  <span>{lastFix.summary}</span>
                  <span className="small muted">
                    {lastFix.reported_by}
                    {lastFix.commit_sha && <> · <span className="mono">{lastFix.commit_sha.slice(0, 10)}</span></>}
                    {stages[3].state === "done" ? " · deployed" : " · not deployed yet"}
                  </span>
                </div>
              ) : (
                <p className="small muted">No fix reported. Coding agents report fixes with the MCP tool <span className="mono">report_fix_result</span>.</p>
              )}
              {issue.status === "fix_in_progress" && issue.verification !== "pending" && <MarkDeployedButton id={id} />}
              {issue.status !== "resolved" && issue.status !== "ignored" && (
                <details>
                  <summary className="small muted" style={{ cursor: "pointer" }}>
                    Record a fix manually
                  </summary>
                  <div style={{ marginTop: 12 }}>
                    <ReportFixForm id={id} />
                  </div>
                </details>
              )}
              <p className="small faint">Verified means that the source of the error confirmed it did not come back during the observation window. If Uptime only heard nothing, it says so instead.</p>
            </div>
          </Panel>

          <Panel title="GitHub">
            <div className="panel-body">
              {issue.github_issue_url ? (
                <a className="link" href={issue.github_issue_url} target="_blank" rel="noreferrer noopener">
                  {issue.github_issue_url}
                </a>
              ) : github ? (
                <details>
                  <summary className="btn btn-sm" style={{ listStyle: "none" }}>
                    Draft a GitHub issue
                  </summary>
                  <div style={{ marginTop: 14 }}>
                    <GithubIssueForm id={id} repo={github.config.repo ?? ""} title={`[Uptime] ${issue.title}`.slice(0, 250)} body={packet.markdown} />
                  </div>
                </details>
              ) : (
                <p className="small muted">
                  <Link className="link" href={`/app/projects/${issue.project_id}/integrations#github`}>Connect GitHub</Link> to create issues from here.
                </p>
              )}
            </div>
          </Panel>

          <Panel title="Timeline">
            {timeline.events.length || timeline.fixes.length ? (
              <div className="timeline">
                {[
                  ...timeline.events.map((e) => ({ at: e.occurred_at, kind: e.kind, text: e.kind === "error" ? e.message ?? e.title : e.title, src: e.source })),
                  ...timeline.fixes.map((f) => ({ at: f.created_at, kind: "fix", text: `Fix reported: ${f.summary}`, src: f.reported_by })),
                  ...timeline.investigations.map((v) => ({ at: v.created_at, kind: "note", text: `Investigation: ${v.question ?? v.notes ?? ""}`, src: v.created_by })),
                ]
                  .sort((a, b) => +new Date(b.at) - +new Date(a.at))
                  .slice(0, 20)
                  .map((e, i) => (
                    <div key={i} className="tl-item">
                      <span className="tl-dot" data-kind={e.kind} />
                      <div style={{ minWidth: 0 }}>
                        <div className="small truncate">{e.text}</div>
                        <div className="item-meta">{e.src}</div>
                      </div>
                      <span className="small faint">{ago(e.at)}</span>
                    </div>
                  ))}
              </div>
            ) : (
              <Empty title="No events" />
            )}
          </Panel>
        </div>
      </div>
    </div>
  );
}

function Cites({ ids }: { ids: string[] }) {
  return ids.map((e) => (
    <span className="cite" key={e} title="Evidence id">
      {e}
    </span>
  ));
}

function DiagnosisView({ d }: { d: DiagnosisRow }) {
  const o = d.output!;
  return (
    <div className="stack" style={{ ["--gap" as string]: "18px" }}>
      <div className="stack" style={{ ["--gap" as string]: "6px" }}>
        <p style={{ fontSize: 15, color: "var(--fg)" }}>{o.summary}</p>
        <p className="muted">{o.plain_english}</p>
      </div>
      <div className="row wrap small" style={{ ["--gap" as string]: "8px" }}>
        <span className={`badge ${o.confidence === "high" ? "badge-ok" : o.confidence === "medium" ? "badge-warn" : "badge-outline"}`}>{o.confidence} confidence</span>
        <span className="badge badge-outline">deployment related: {o.deployment_related}</span>
        <span className="faint">{ago(d.created_at)}</span>
      </div>
      <p className="small muted">{o.confidence_reason}</p>
      <div className="dx-section">
        <span className="eyebrow">Impact</span>
        <p>{o.impact.description}{o.impact.known_affected ? ` Affected: ${o.impact.known_affected}.` : ""}</p>
        <p className="small muted">Severity {o.severity}: {o.severity_reason}</p>
      </div>
      {o.observed_facts.length > 0 && (
        <div className="dx-section">
          <span className="eyebrow">Observed facts</span>
          <ul>
            {o.observed_facts.map((f, i) => (
              <li key={i}>
                {f.statement}
                <Cites ids={f.evidence} />
              </li>
            ))}
          </ul>
        </div>
      )}
      {o.hypotheses.length > 0 && (
        <div className="dx-section">
          <span className="eyebrow">Hypotheses, not confirmed</span>
          <ul>
            {o.hypotheses.map((h, i) => (
              <li key={i}>
                <span className="faint">[{h.likelihood}]</span> {h.cause}
                <Cites ids={h.evidence} />
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="dx-section">
        <span className="eyebrow">Recommended action</span>
        <p>{o.recommended_action}</p>
      </div>
      {o.investigation_steps.length > 0 && (
        <div className="dx-section">
          <span className="eyebrow">Investigation steps</span>
          <ol style={{ margin: 0, paddingLeft: 18, display: "grid", gap: 6, color: "var(--fg-2)" }}>
            {o.investigation_steps.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
        </div>
      )}
      {o.missing_information.length > 0 && (
        <div className="dx-section">
          <span className="eyebrow">Missing information</span>
          <ul>{o.missing_information.map((s, i) => <li key={i}>{s}</li>)}</ul>
        </div>
      )}
      {d.evidence && (
        <details>
          <summary className="small muted" style={{ cursor: "pointer" }}>
            Evidence given to the model ({d.evidence.items.length} items, redacted)
          </summary>
          <div style={{ marginTop: 10 }}>
            <CodeBlock code={d.evidence.items.map((e) => `${e.id} [${e.type}] ${JSON.stringify(e.data)}`).join("\n")} copy={false} />
          </div>
        </details>
      )}
    </div>
  );
}
