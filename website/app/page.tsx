import Link from "next/link";
import { Tick02Icon } from "@hugeicons/core-free-icons";
import { HugeiconsIcon } from "@hugeicons/react";
import type { ReactNode } from "react";
import { CodeBlock } from "@/components/client";
import { ArrowLink } from "@/components/ui";
import { Hero } from "../components/hero";
import { HowItWorks } from "../components/how-it-works";
import { GithubButton, REPO_URL, SiteFooter, SiteHeader } from "../components/site";

function Card({ title, tag, text, className = "", children }: { title: string; tag: string; text: string; className?: string; children?: ReactNode }) {
  return (
    <div className={`card ${className}`}>
      <div className="card-text">
        <h3>{title}</h3>
        <span className="tag">{tag}</span>
        <p>{text}</p>
      </div>
      {children}
    </div>
  );
}

const TRUST = [
  ["Private by default", "Keys", "Provider keys are encrypted. Common secrets, emails and IP addresses are removed before a model sees any evidence. AI can be switched off entirely."],
  ["No invented findings", "Evidence", "Empty states stay empty until a real signal arrives. Demo data is labelled. Diagnoses separate facts from hypotheses."],
  ["Read-only where it can be", "Access", "GitHub access to only the repositories you choose, verified webhook signatures, and workspace isolation enforced by Postgres row-level security."],
  ["Your infrastructure", "Self-hosted", "You run the app, the worker and the database. Uptime has no hosted service and sends no telemetry to its maintainers."],
];

const INTEGRATIONS = [
  ["Sentry", "Errors, by signed webhook", "Issue and event read. The token adds stack traces and lets Uptime confirm that an error stopped."],
  ["Vercel", "Deployments, by signed webhook", "A read token is optional, to load past deployments."],
  ["GitHub", "Recent commits, and issues you choose to create", "Only the repositories you pick."],
  ["HTTP checks", "Whether your app responds as expected", "None"],
  ["Claude Code, Codex and other MCP clients", "Fix briefs, and fixes reported back", "A token you can revoke."],
];

const INSTALL = `git clone ${REPO_URL}.git
cd uptime
sh scripts/setup.sh      # writes .env with generated secrets
docker compose up -d --build`;

function Rows({ head, rows }: { head: [string, string]; rows: Array<[string, string]> }) {
  return (
    <div className="art">
      <div className="tile tile-rows">
        <div className="tile-head"><span>{head[0]}</span><span>{head[1]}</span></div>
        {rows.map(([label, value]) => <div key={label}><b>{label}</b><span>{value}</span></div>)}
      </div>
    </div>
  );
}

export default function Home() {
  return (
    <div className="site">
      <SiteHeader />
      <main>
        <section className="lp-hero wrap-x">
          <h1 className="lp-h1">Know what broke.<br />Know it’s fixed.</h1>
          <p className="lp-sub">
            <strong>For apps built with coding agents.</strong> Uptime explains problems in plain language, briefs your agent on the fix, and checks in production whether it worked. Free, open source, and runs on your own server.
          </p>
          <div className="lp-actions">
            <Link href="#install" className="btn btn-primary">Install Uptime</Link>
            <Link href="/demo" className="btn">Try the live demo</Link>
            <GithubButton className="btn btn-ghost">View on GitHub</GithubButton>
          </div>
        </section>

        <section className="lp-section wrap-x" id="product">
          <div className="rule" />
          <h2 className="sr-only">What it does</h2>
          <div className="cards lp-cards">
            <Card title="Errors" tag="Detect" text="Sentry errors, Vercel deployments and HTTP checks, with repeats grouped into one issue.">
              <div className="art art-bleed">
                <div className="tile">
                  <span className="tile-head"><span>storefront</span><span>after b2e41c7</span></span>
                  <span className="big">14 events</span>
                  One TypeError at checkout, one issue.
                </div>
                <div className="bars" aria-hidden>
                  {[26, 32, 24, 38, 100].map((h, i) => <i key={i} style={{ height: `${h}%` }} />)}
                </div>
              </div>
            </Card>
            <Card title="Answers" tag="Understand" text="A plain-English diagnosis where facts cite their source and guesses are labelled.">
              <div className="art">
                <div className="tile">
                  <span className="tile-head"><span>Observed fact</span><span className="mono">E1 · E3</span></span>
                  <b>Checkout fails when a cart has no discount.</b>
                  First seen after “Add discount codes” went live.
                </div>
                <div className="tile">
                  <span className="tile-head"><span>Hypothesis, not confirmed</span></span>
                  <b>The price lookup assumes a discount exists.</b>
                </div>
              </div>
            </Card>
            <Card title="Questions" tag="Investigate" text="Ask about your app in your own words. Answers come from its issues, deploys and checks.">
              <div className="art">
                <span className="bubble">Has the latest fix worked?</span>
                <div className="tile">
                  <b>Not proven yet.</b>
                  The fix is deployed and the error has not come back, but the observation window is still open.
                </div>
              </div>
            </Card>
            <Card title="Proof" tag="Verify" text="Verified means the fix is live and the source of the error confirms it stopped. No proof, no green badge.">
              <div className="art">
                <div className="tile">
                  <span className="tile-head"><span>Verified resolved</span></span>
                  <div className="ticks">
                    {["Fix deployed", "Sentry: not seen since", "HTTP checks passing"].map((t) => (
                      <span key={t}><HugeiconsIcon icon={Tick02Icon} size={16} strokeWidth={3.5} aria-hidden /> {t}</span>
                    ))}
                  </div>
                </div>
              </div>
            </Card>
            <Card title="Your agent" tag="Fix" className="card-wide" text="Claude Code and Codex pull the brief over MCP, fix the code, and report back.">
              <div className="art">
                <div className="tile log">
                  <div className="tile-head"><span>MCP calls</span><span>storefront</span></div>
                  {[["09:40:58", "list_open_issues"], ["09:41:02", "get_fix_packet"], ["09:47:31", "report_fix_result"]].map(([t, tool]) => (
                    <div key={tool}><span>{t}</span><em>{tool}</em><span>claude-code</span><u>ok</u></div>
                  ))}
                </div>
              </div>
            </Card>
          </div>
          <p className="eyebrow lp-note">Shown with sample data</p>
        </section>

        <section className="lp-section wrap-x" id="how">
          <div className="rule" />
          <div className="lp-head">
            <h2 className="lp-h2">How Uptime works</h2>
            <ArrowLink href="/docs/ai">What the AI sees</ArrowLink>
            <p>For solo founders, indie hackers and small teams without an on-call rotation. Uptime finds the problem and checks the fix. AI explains it, and you decide what to change.</p>
          </div>
          <HowItWorks />
          <div className="lp-example">
            <h3>One issue, start to finish</h3>
            <span className="eyebrow">Shown with sample data</span>
          </div>
          <div className="lp-stage">
            <Hero />
          </div>
        </section>

        <section className="lp-section wrap-x" id="agents">
          <div className="rule" />
          <div className="lp-head">
            <h2 className="lp-h2">Your agent can read production, not just code.</h2>
            <ArrowLink href="/docs/mcp">MCP setup</ArrowLink>
            <p>Copy a ready-made fix prompt from any issue and paste it into your agent. Or connect over MCP, and your agent finds issues and reports fixes itself. Uptime gives you the setup command with your own address filled in.</p>
          </div>
          <div className="lp-code">
            <CodeBlock code={`claude mcp add --transport http uptime \\\n  http://localhost:3000/api/mcp \\\n  --header "Authorization: Bearer $UPTIME_TOKEN"\n\n> Use Uptime to find the most important production issue,\n  fix it, and report the result.`} copy={false} />
          </div>
        </section>

        <section className="lp-section wrap-x" id="models">
          <div className="rule" />
          <div className="lp-head">
            <h2 className="lp-h2">Local model or API key. You control the spend.</h2>
            <ArrowLink href="/docs/self-hosting#local-models">Set up a local model</ArrowLink>
            <p>Run diagnoses on hardware you already own, or connect the AI provider you already use. Switch whenever you like.</p>
            <span className="eyebrow">Shown with sample data</span>
          </div>
          <div className="cards cards-2">
            <Card title="Run it locally" tag="No token bill" className="card-mid" text="Self-host with Ollama, LM Studio or vLLM. With a local model, issue evidence is never sent to an AI company.">
              <Rows head={["Ollama", "on your machine"]} rows={[["Model", "qwen2.5-coder:7b"], ["API key", "not needed"]]} />
            </Card>
            <Card title="Use your API key" tag="Quick setup" className="card-mid" text="Paste a key from OpenAI, Anthropic or Gemini. Your provider bills you directly, not through Uptime.">
              <Rows head={["Usage", "last 30 days"]} rows={[["Tokens", "logged for every diagnosis and answer"], ["Cost", "estimated for common models"]]} />
            </Card>
            <Card title="Wakes up when something breaks" tag="On demand" className="card-mid" text="Uptime calls a model when an issue is new, comes back, or you or your agent ask. Quiet days use no tokens.">
              <Rows head={["What happened", "Model"]} rows={[["New error at checkout", "diagnosis"], ["Same error, 13 more times", "no call"], ["You asked a question", "answer"]]} />
            </Card>
            <Card title="Works without AI" tag="Optional" className="card-mid" text="Switch AI off and keep detection, grouping, fix briefs and verification.">
              <div className="art">
                <div className="tile">
                  <span className="tile-head"><span>Still on with AI off</span></span>
                  <div className="ticks">
                    {["Detection", "Grouping", "Fix briefs", "Verification"].map((t) => (
                      <span key={t}><HugeiconsIcon icon={Tick02Icon} size={16} strokeWidth={3.5} aria-hidden /> {t}</span>
                    ))}
                  </div>
                </div>
              </div>
            </Card>
          </div>
        </section>

        <section className="lp-section wrap-x" id="integrations">
          <div className="rule" />
          <div className="lp-head">
            <h2 className="lp-h2">Connects to what you already use.</h2>
            <ArrowLink href="/docs/integrations">Integration details</ArrowLink>
            <p>Every connection is optional. HTTP checks alone are enough to start.</p>
          </div>
          <div className="prose lp-table">
            <table>
              <thead><tr><th>Connect</th><th>What Uptime gets</th><th>Access it needs</th></tr></thead>
              <tbody>
                {INTEGRATIONS.map(([name, what, access]) => <tr key={name}><td><strong>{name}</strong></td><td>{what}</td><td>{access}</td></tr>)}
              </tbody>
            </table>
          </div>
        </section>

        <section className="lp-section wrap-x" id="install">
          <div className="rule" />
          <div className="lp-head">
            <h2 className="lp-h2">Install it on your server.</h2>
            <ArrowLink href="/docs/self-hosting">Full installation guide</ArrowLink>
            <p>You need a machine with Docker and Compose. Sentry and Vercel can only reach it at a public HTTPS address; everything else works without one.</p>
          </div>
          <div className="lp-code">
            <CodeBlock code={INSTALL} />
          </div>
          <p className="lp-after">Open http://localhost:3000 and create the first account. Sign-up then closes. To try Uptime without Docker, run <code>npm install && npm run dev</code> with Node.js 22 or later.</p>
        </section>

        <section className="lp-section wrap-x">
          <div className="rule" />
          <div className="lp-head">
            <h2 className="lp-h2">Your keys, your data, your server.</h2>
            <ArrowLink href="/docs/security">Security</ArrowLink>
          </div>
          <div className="cards cards-2">
            {TRUST.map(([title, tag, text]) => <Card key={title} title={title} tag={tag} text={text} className="card-plain" />)}
          </div>
        </section>

        <section className="lp-section wrap-x">
          <div className="lp-cta">
            <h2>Free, and open to contributions.</h2>
            <p>Uptime is MIT licensed. Read the code, report a problem, or <Link href="/docs/contributing" className="link">send a change</Link>.</p>
            <div className="lp-actions">
              <GithubButton className="btn btn-primary">View on GitHub</GithubButton>
              <Link href="/docs" className="btn btn-ghost">Read the docs</Link>
            </div>
          </div>
        </section>
      </main>
      <SiteFooter />
    </div>
  );
}
