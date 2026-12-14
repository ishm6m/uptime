"use client";

// Landing hero, built on the StageShow kit (website/components/stageshow, MIT) from its dark-hero gold example.
// Story in one loop: an error group appears after a deploy, a fix is reported, and the same pill
// turns to Verified once the error stays away. One lit color (green), only at the end.
// Real strings: project, error, deploy commit, counts, statuses. The rest is placeholder bars.

import { GitCommitHorizontalIcon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import { Badge, Bar, Collapse, Spinner, Stage, Window, type Act } from "./stageshow/kit";
import "./hero.css";

type S = { open: boolean; n: number; phase: "new" | "verifying" | "verified" };
const initial: S = { open: false, n: 0, phase: "new" };

async function script(a: Act<S>) {
  await a.wait(800);
  a.put({ open: true, n: 1 });
  for (const n of [3, 7, 14]) {
    await a.wait(420);
    a.put({ n });
  }
  await a.wait(1100);
  a.put({ phase: "verifying" });
  await a.wait(2000);
  a.put({ phase: "verified" });
  await a.wait(2200);
  a.put({ open: false });
  await a.wait(700);
  await a.snap(initial);
}

const LABEL = { new: "New · after deploy", verifying: "Fix deployed · verifying", verified: "Verified resolved" } as const;

export function Hero() {
  return (
    <Stage<S> width={1136} height={500} compact={{ below: 700, width: 358, height: 420 }} theme="dark" initial={initial} poster={{ open: true, n: 14, phase: "verified" }} script={script} className="uh">
      {(s, _rect, layout) => (
        <Window url="uptime.example.com/app/projects/storefront" className="uh-win" sidebarWidth={220} sidebar={layout === "compact" ? undefined : <Side />}>
          <div className="uh-body">
            <header className="uh-head">
              <span className="uh-title">Issues</span>
              <span className="uh-proj">storefront</span>
            </header>
            <div className="uh-list">
              <Collapse open={s.open} reveal="drop">
                <div className="uh-row" data-lead>
                  <span className="uh-sev">critical</span>
                  <span className="uh-lines">
                    <span className="uh-msg">TypeError: Cannot read properties of undefined (reading &apos;price&apos;)</span>
                    <span className="uh-meta">
                      <span className="uh-meta__item">
                        <HugeiconsIcon icon={GitCommitHorizontalIcon} size={12} strokeWidth={2} />
                        b2e41c7 · Add discount codes
                      </span>
                      <span className="uh-count">{s.n} events</span>
                    </span>
                  </span>
                  <Badge tone={s.phase === "verified" ? "success" : "neutral"} className="uh-badge" icon={<Mark on={s.phase !== "new"} done={s.phase === "verified"} />}>
                    {LABEL[s.phase]}
                  </Badge>
                </div>
              </Collapse>
              {[0, 1, 2].map((i) => (
                <div key={i} className="uh-row uh-row--filler">
                  <Bar w={44} h={7} r={3.5} tone={1} />
                  <span className="uh-lines">
                    <Bar w={[220, 170, 240][i]} h={8} r={4} tone={2} />
                    <Bar w={120} h={7} r={3.5} tone={1} />
                  </span>
                  <Bar w={64} h={18} r={9} tone={1} />
                </div>
              ))}
            </div>
          </div>
        </Window>
      )}
    </Stage>
  );
}

function Mark({ on, done }: { on: boolean; done: boolean }) {
  return (
    <span className="uh-mark" data-state={done ? "done" : on ? "busy" : "idle"}>
      <Spinner size={8} />
      <i className="uh-dot" />
    </span>
  );
}

function Side() {
  return (
    <nav className="uh-side">
      {[70, 54, 88, 60].map((w, i) => (
        <span key={i} className="uh-nav" data-active={i === 0 || undefined}>
          <Bar w={12} h={12} r={3} tone={i === 0 ? 4 : 2} />
          <Bar w={w} h={6} tone={i === 0 ? 4 : 2} />
        </span>
      ))}
    </nav>
  );
}
