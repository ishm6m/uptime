import type { ReactNode } from "react";
import { IssueStatus } from "@/components/ui";
import "./how-it-works.css";

// The real pipeline: lib/ingest.ts → lib/ai/diagnose.ts → reportFix in lib/issues.ts → lib/verify.ts.
// Wide screens place steps in three lanes by who acts; narrow screens read as a list that names the actor.

function Step({ at, title, who, status, children }: { at: string; title: string; who: string; status: ReactNode; children: ReactNode }) {
  return (
    <li className={`flow-node flow-${at}`}>
      <div className="flow-title">
        <h3>{title}</h3>
        <span className="tag flow-who">{who}</span>
      </div>
      <p>{children}</p>
      {status}
    </li>
  );
}

const SIGNALS = [
  ["Errors", "Sentry webhook"],
  ["Deploys", "Vercel webhook"],
  ["Health", "HTTP checks"],
  ["Commits", "GitHub API"],
];

export function HowItWorks() {
  return (
    <div className="flow">
      <div className="flow-lanes" aria-hidden>
        <span><b>Uptime</b> automatic</span>
        <span><b>AI model</b><br />optional</span>
        <span><b>You or your agent</b><br />your decision</span>
      </div>
      <ol>
        <li className="flow-node flow-app">
          <h3>Your production app</h3>
          <dl>
            {SIGNALS.map(([what, how]) => <div key={what}><dt>{what}</dt><dd>{how}</dd></div>)}
          </dl>
        </li>
        <Step at="group" title="Group" who="Automatic" status={<IssueStatus status="new" />}>
          Turns repeated errors into one issue and links the deploy that came before it.
        </Step>
        <Step at="diagnose" title="Diagnose" who="AI, optional" status={<IssueStatus status="open" />}>
          Explains the evidence, with secrets removed. Facts cite sources, guesses are labelled.
        </Step>
        <Step at="fix" title="Fix" who="You or your agent" status={<IssueStatus status="fix_in_progress" />}>
          Review the brief, ship the fix and report it. Uptime never changes your code.
        </Step>
        <Step at="verify" title="Verify" who="Automatic" status={<IssueStatus status="resolved" resolution="verified" />}>
          Watches production. Passes only with proof that the error stopped; otherwise it says what is missing.
        </Step>
        <li className="flow-loop">
          <p><b>Error comes back?</b> The issue reopens and is diagnosed again.</p>
        </li>
      </ol>
    </div>
  );
}
