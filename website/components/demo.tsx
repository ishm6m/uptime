"use client";

// The app with sample data, running only in the visitor's browser. Screens follow src/app/app/(shell).
// It uses buttons and no <form>: the website's security headers block every form submission.

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import Link from "next/link";
import { AlertCircleIcon, DashboardSquare01Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { CopyButton, NavToggle } from "@/components/client";
import { Demo, DeployStatus, HealthStatus, IssueStatus, Panel, Severity, Verification } from "@/components/ui";
import { DEPLOYS, ISSUES, packet, QUESTIONS, type DemoIssue, type Step, type Steps } from "./demo-data";

const STATUS = ["new", "fix_in_progress", "fix_in_progress", "resolved"];
const VERIFICATION = ["none", "none", "pending", "passed"];
const cols = (v: string) => ({ ["--cols" as string]: v });
const gap = (v: number) => ({ ["--gap" as string]: `${v}px` });

// The open screen lives in the URL hash, so the browser's Back button works.
const onHash = (cb: () => void) => {
  window.addEventListener("hashchange", cb);
  return () => window.removeEventListener("hashchange", cb);
};

export function DemoApp() {
  const view = useSyncExternalStore(onHash, () => window.location.hash.slice(1), () => "");
  const [steps, setSteps] = useState<Steps>({ checkout: 0, image: 0 });
  // Fixes in the order they went live, newest first.
  const [live, setLive] = useState<DemoIssue[]>([]);
  const main = useRef<HTMLElement>(null);
  const shown = useRef(view);
  const issue = ISSUES.find((i) => i.id === view);

  useEffect(() => {
    if (shown.current === view) return;
    shown.current = view;
    document.querySelector(".shell")?.removeAttribute("data-nav-open");
    main.current?.focus({ preventScroll: true });
    window.scrollTo(0, 0);
  }, [view]);

  function advance(i: DemoIssue) {
    const next = (steps[i.id] + 1) as Step;
    setSteps({ ...steps, [i.id]: next });
    if (next === 2) setLive([i, ...live]);
  }

  return (
    <>
      <div className="demo-bar">
        <span><strong>Demo with sample data.</strong> It runs only in your browser.</span>
        <span className="row">
          <Link href="/" className="btn btn-ghost btn-sm">Back to website</Link>
          <Link href="/#install" className="btn btn-primary btn-sm">Install Uptime</Link>
        </span>
      </div>
      <div className="shell">
        <div className="mobile-bar">
          <a href="#overview" className="brand"><span className="brand-mark" /> Uptime</a>
          <NavToggle />
        </div>
        <aside className="sidebar">
          <a href="#overview" className="brand" style={{ padding: "4px 12px" }}><span className="brand-mark" /> Uptime</a>
          <nav className="nav" aria-label="Main">
            <a href="#overview" aria-current={issue ? undefined : "page"}>
              <HugeiconsIcon icon={DashboardSquare01Icon} size={16} aria-hidden /> Overview
            </a>
          </nav>
          <nav className="nav" aria-label="Issues">
            <div className="nav-label eyebrow">Issues</div>
            {ISSUES.map((i) => (
              <a key={i.id} href={`#${i.id}`} aria-current={issue === i ? "page" : undefined}>
                <HugeiconsIcon icon={AlertCircleIcon} size={16} aria-hidden />
                <span className="truncate grow">{i.title}</span>
              </a>
            ))}
          </nav>
        </aside>
        <main className="main" ref={main} tabIndex={-1} style={{ outline: "none" }}>
          {issue ? <Issue key={issue.id} i={issue} step={steps[issue.id]} advance={() => advance(issue)} /> : <Overview steps={steps} live={live} />}
        </main>
      </div>
    </>
  );
}

function Overview({ steps, live }: { steps: Steps; live: DemoIssue[] }) {
  const [asked, setAsked] = useState<number | null>(null);
  const open = ISSUES.filter((i) => steps[i.id] < 3).length;
  const health = live.length && !open ? "healthy" : "degraded";
  const reason = !live.length ? "Latest production deployment failed" : open ? `${open} open issue${open > 1 ? "s" : ""}` : "No open issues";
  const deploys = [...live.map((i) => ({ sha: i.fix.sha, message: i.fix.commit, when: "just now", status: "ready", newIssues: 0 })), ...DEPLOYS];

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="row wrap" style={gap(12)}>
            <h1>Demo storefront</h1>
            <Demo />
            <HealthStatus health={health} />
          </div>
          <p className="sub">{reason}.</p>
        </div>
      </div>

      <div className="metrics" role="list">
        {[["Open issues", open], ["Verified fixes", ISSUES.length - open], ["Deployments", deploys.length]].map(([label, value]) => (
          <div className="metric" role="listitem" key={label}>
            <span className="eyebrow">{label}</span>
            <span className="value">{value}</span>
          </div>
        ))}
      </div>

      <div className="grid-2">
        <div className="stack" style={gap(20)}>
          <Panel title="Issues" action={<span className="small muted">open one to try a fix</span>}>
            <div className="list">
              {ISSUES.map((i) => (
                <a key={i.id} href={`#${i.id}`} className="item" style={cols("64px minmax(0,1fr) auto")}>
                  <Severity s={i.severity} />
                  <div style={{ minWidth: 0 }}>
                    <div className="item-title truncate">{i.title}</div>
                    <div className="item-meta">
                      <span>{i.occurrences}×</span>
                      <span>last {i.last}</span>
                      {i.deploy && <span style={{ color: "var(--warn)" }}>after a deploy</span>}
                    </div>
                  </div>
                  <IssueStatus status={STATUS[steps[i.id]]} resolution="verified" />
                </a>
              ))}
            </div>
          </Panel>

          <Panel title="Ask about this application" pad>
            <div className="stack">
              <p className="small muted">Pick a question. These answers were written for the demo. In your own Uptime you can ask anything, and your AI model answers from your data.</p>
              <div className="row wrap" style={gap(6)}>
                {QUESTIONS.map(([q], n) => (
                  <button key={q} type="button" className="btn btn-ghost btn-sm demo-ask" aria-pressed={asked === n} onClick={() => setAsked(n)}>{q}</button>
                ))}
              </div>
              <div role="status">
                {asked !== null && (
                  <div className="stack dx-section" style={gap(8)}>
                    <span className="eyebrow">Sample answer</span>
                    <p className="small muted">“{QUESTIONS[asked][0]}”</p>
                    <p>{QUESTIONS[asked][1](steps)}</p>
                  </div>
                )}
              </div>
            </div>
          </Panel>
        </div>

        <Panel title="Recent deployments">
          <div className="list">
            {deploys.map((d) => (
              <div className="item" key={d.sha}>
                <div style={{ minWidth: 0 }}>
                  <div className="truncate small">{d.message}</div>
                  <div className="item-meta">
                    <span className="mono">{d.sha}</span>
                    <span>{d.when}</span>
                    {d.newIssues > 0 && <span style={{ color: "var(--warn)" }}>+{d.newIssues} issue</span>}
                  </div>
                </div>
                <DeployStatus status={d.status} />
              </div>
            ))}
          </div>
        </Panel>
      </div>
    </div>
  );
}

function Issue({ i, step, advance }: { i: DemoIssue; step: Step; advance: () => void }) {
  const d = i.diagnosis;
  const markdown = packet(i);
  const next = [
    { text: "Your coding agent would take the fix packet below, change the code and report back. Play that step here.", button: "Let the agent fix it" },
    { text: "Fix reported. Uptime waits until it is live in production.", button: "Deploy the fix" },
    { text: `Fix deployed. Uptime is watching production for ${i.window} to see if the error comes back.${i.weak ? " This error was seen only once, so a quiet window is weak evidence." : ""}`, button: `Skip ahead ${i.window}` },
    { text: `Verified: the fix is live, and the error's source confirms that it did not come back in ${i.window}. If the source could not confirm it, this would say “not enough evidence”. If the error returns later, Uptime reopens the issue.`, button: null },
  ][step];
  const timeline = [
    step >= 3 && ["check", "Verified resolved", "uptime", "just now"],
    step >= 2 && ["deployment", `Deployment ready · ${i.fix.sha}`, "demo", "just now"],
    step >= 1 && ["fix", `Fix reported: ${i.fix.summary}`, "claude-code", "just now"],
    ["error", i.message, "demo", i.last],
    i.occurrences > 1 && ["error", `First of ${i.occurrences} occurrences`, "demo", i.first],
    i.deploy && ["deployment", "Deployment ready · 9f3c2ab", "demo", "3 h ago"],
  ].filter((e): e is string[] => Array.isArray(e));

  return (
    <div className="page">
      <div className="stack" style={gap(10)}>
        <div className="crumbs"><a href="#overview">Overview</a> <span>/</span> <span>Issue</span></div>
        <div className="row wrap" style={gap(10)}>
          <Severity s={i.severity} />
          <IssueStatus status={STATUS[step]} resolution="verified" />
          <Verification v={VERIFICATION[step]} />
          <Demo />
        </div>
        <h1 style={{ overflowWrap: "anywhere" }}>{i.title}</h1>
        <div className="item-meta">
          <span>{i.occurrences} occurrence{i.occurrences === 1 ? "" : "s"}</span>
          <span>first {i.first}</span>
          <span>last {i.last}</span>
          <span>production</span>
        </div>
      </div>

      <div className={`notice demo-next ${step === 3 ? "notice-ok" : step === 2 ? "notice-warn" : ""}`}>
        <span role="status">{next.text}</span>
        {next.button ? (
          <button type="button" className="btn btn-primary btn-sm" onClick={advance}>{next.button}</button>
        ) : (
          <a href="#overview" className="btn btn-primary btn-sm">Back to overview</a>
        )}
      </div>

      <div className="grid-2">
        <div className="stack" style={gap(20)}>
          <Panel title={<span className="row">Diagnosis <span className="badge badge-outline">AI · sample</span></span>} pad>
            <div className="stack" style={gap(18)}>
              <div className="stack" style={gap(6)}>
                <p style={{ fontSize: 15, color: "var(--fg)" }}>{d.summary.replaceAll("`", "")}</p>
                <p className="muted">{d.plain}</p>
              </div>
              <div className="row wrap small" style={gap(8)}>
                <span className={`badge ${d.confidence === "medium" ? "badge-warn" : "badge-outline"}`}>{d.confidence} confidence</span>
                <span className="badge badge-outline">deployment related: {d.deployment}</span>
              </div>
              <p className="small muted">{d.reason}</p>
              <div className="dx-section">
                <span className="eyebrow">Observed facts</span>
                <ul>{d.facts.map(([f, ids]) => <li key={f}>{f}<Cites ids={ids} /></li>)}</ul>
              </div>
              <div className="dx-section">
                <span className="eyebrow">Hypotheses, not confirmed</span>
                <ul><li><span className="faint">[{d.hypothesis[1]}]</span> {d.hypothesis[0]}<Cites ids={d.hypothesis[2]} /></li></ul>
              </div>
              <div className="dx-section">
                <span className="eyebrow">Recommended action</span>
                <p>{d.action}</p>
              </div>
              <div className="dx-section">
                <span className="eyebrow">Missing information</span>
                <ul><li>{d.missing}</li></ul>
              </div>
            </div>
          </Panel>

          <Panel title="Error">
            <div className="panel-body stack">
              <pre className="code" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{i.message}</pre>
              <div className="small muted">Culprit: <span className="mono">{i.culprit}</span></div>
              {i.stack.length ? (
                <div className="stackframes">
                  {i.stack.map((f) => <div key={f.at} className={f.app ? "app" : undefined}>{f.fn} <span className="faint">{f.at}</span></div>)}
                </div>
              ) : (
                <p className="small faint">No stack trace in the evidence.</p>
              )}
            </div>
          </Panel>

          <Panel title="Fix packet" action={<CopyButton value={markdown} label="Copy for Claude Code / Codex" className="btn btn-primary btn-sm" />}>
            <div className="panel-body stack">
              <p className="small muted">In your own Uptime, paste this into your coding agent, or let the agent fetch it over MCP.</p>
              <pre className="code" tabIndex={0} aria-label="Fix packet" style={{ maxHeight: 320, whiteSpace: "pre-wrap" }}>{markdown}</pre>
            </div>
          </Panel>
        </div>

        <div className="stack" style={gap(20)}>
          <Panel title="Details" pad>
            <dl className="kv">
              <dt>First seen</dt><dd>{i.first}</dd>
              <dt>Last seen</dt><dd>{i.last}</dd>
              <dt>Deployment</dt>
              <dd>{i.deploy ?? <span className="muted">No deployment found shortly before it started</span>}</dd>
            </dl>
          </Panel>

          <Panel title="Fix &amp; verification">
            <div className="panel-body stack">
              {step > 0 ? (
                <div className="stack" style={gap(4)}>
                  <span className="eyebrow">Latest fix report · just now</span>
                  <span>{i.fix.summary}</span>
                  <span className="small muted">claude-code · <span className="mono">{i.fix.sha}</span>{step > 1 ? " · deployed" : " · not deployed yet"}</span>
                </div>
              ) : (
                <p className="small muted">No fix reported yet.</p>
              )}
              <p className="small faint">Verified means that the source of the error confirmed it did not come back during the observation window. If Uptime only heard nothing, it says so instead.</p>
            </div>
          </Panel>

          <Panel title="Timeline">
            <div className="timeline">
              {timeline.map(([kind, text, src, when]) => (
                <div key={text} className="tl-item">
                  <span className="tl-dot" data-kind={kind} />
                  <div style={{ minWidth: 0 }}>
                    <div className="small truncate">{text}</div>
                    <div className="item-meta">{src}</div>
                  </div>
                  <span className="small faint">{when}</span>
                </div>
              ))}
            </div>
          </Panel>
        </div>
      </div>
    </div>
  );
}

const Cites = ({ ids }: { ids: string[] }) => ids.map((e) => <span className="cite" key={e} title="Evidence id">{e}</span>);
