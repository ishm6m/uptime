"use client";

import { useActionState, useRef } from "react";
import { ArrowUp02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { askAction, type ActionState } from "@/app/actions";
import { Submit } from "./client";

type Answer = {
  answer: string;
  facts: Array<{ statement: string; evidence: string[] }>;
  hypotheses: string[];
  next_steps: string[];
  missing_information: string[];
};

const SUGGESTIONS = [
  "Which issues should I fix first?",
  "What happened after the latest deployment?",
  "Explain the top issue like I'm not a developer.",
  "What should I ask Claude Code to investigate?",
  "Has the latest fix actually worked?",
];

export function AskBox({ projectId, issueId, aiReady }: { projectId: string; issueId?: string; aiReady: boolean }) {
  const [state, action] = useActionState<ActionState, FormData>(askAction, undefined);
  const input = useRef<HTMLTextAreaElement>(null);
  const data = state?.data as { answer: Answer; model: string; question: string } | undefined;
  return (
    <div className="stack">
      <form action={action} className="stack" style={{ ["--gap" as string]: "10px" }}>
        <input type="hidden" name="project_id" value={projectId} />
        {issueId && <input type="hidden" name="issue_id" value={issueId} />}
        <label className="sr-only" htmlFor="question">
          Question
        </label>
        <div className="composer">
          <textarea ref={input} id="question" name="question" className="textarea" rows={2} placeholder="Ask about this application's issues, deployments and checks…" required minLength={3} maxLength={1000} disabled={!aiReady} />
          <div className="row" style={{ justifyContent: "flex-end" }}>
            <Submit disabled={!aiReady} className="btn btn-send" pendingText="Reading evidence…">
              <HugeiconsIcon icon={ArrowUp02Icon} size={16} aria-hidden />
              <span className="sr-only">Ask</span>
            </Submit>
          </div>
        </div>
        <div className="row wrap" style={{ ["--gap" as string]: "6px" }}>
          {SUGGESTIONS.slice(0, issueId ? 3 : 5).map((s) => (
            <button
              key={s}
              type="button"
              className="btn btn-ghost btn-sm"
              disabled={!aiReady}
              onClick={() => {
                if (input.current) input.current.value = s;
                input.current?.focus();
              }}
            >
              {s}
            </button>
          ))}
        </div>
      </form>
      {!aiReady && (
        <div className="notice">
          AI is off or no model is configured. <a className="link" href="/app/settings/ai">Configure a model</a> (BYOK or local Ollama).
        </div>
      )}
      {state?.error && <div className="notice notice-bad">{state.error}</div>}
      {data && (
        <div className="stack dx-section" style={{ ["--gap" as string]: "12px" }}>
          <div className="spread">
            <span className="eyebrow">Answer · {data.model}</span>
          </div>
          <p className="small muted">“{data.question}”</p>
          <p>{data.answer.answer}</p>
          {data.answer.facts.length > 0 && (
            <div className="dx-section">
              <span className="eyebrow">Observed facts</span>
              <ul>
                {data.answer.facts.map((f, i) => (
                  <li key={i}>
                    {f.statement}
                    {f.evidence.map((e) => (
                      <span className="cite" key={e}>
                        {e}
                      </span>
                    ))}
                  </li>
                ))}
              </ul>
            </div>
          )}
          {data.answer.hypotheses.length > 0 && (
            <div className="dx-section">
              <span className="eyebrow">Hypotheses</span>
              <ul>{data.answer.hypotheses.map((h, i) => <li key={i}>{h}</li>)}</ul>
            </div>
          )}
          {data.answer.next_steps.length > 0 && (
            <div className="dx-section">
              <span className="eyebrow">Next steps</span>
              <ul>{data.answer.next_steps.map((h, i) => <li key={i}>{h}</li>)}</ul>
            </div>
          )}
          {data.answer.missing_information.length > 0 && (
            <div className="dx-section">
              <span className="eyebrow">Missing information</span>
              <ul>{data.answer.missing_information.map((h, i) => <li key={i}>{h}</li>)}</ul>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
