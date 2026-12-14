# Uptime

**Open-source maintenance for apps built with AI coding agents.** Uptime watches your production app, explains problems in plain language, briefs your coding agent on the fix, and checks in production whether the fix worked.

Detect → Understand → Investigate → Fix → Verify

- **Detect**: Sentry errors and Vercel deployments by signed webhook, plus HTTP uptime checks. Repeated errors are grouped into one issue and linked to the deploy that preceded them.
- **Understand**: AI diagnoses built only from evidence. Facts cite their evidence, guesses are labelled as hypotheses, confidence and missing information are explicit.
- **Investigate**: ask questions about your app; get answers grounded in its issues, deployments and checks.
- **Fix**: copy a fix packet into Claude Code or Codex, let them pull it over MCP, or open a GitHub issue after previewing it.
- **Verify**: a fix counts as verified only when it is deployed and the source of the error confirms that it did not come back during an observation window. Without that evidence, Uptime says *not enough evidence*.

Bring your own model (OpenAI, Anthropic, Gemini, any OpenAI-compatible endpoint) or run fully local with Ollama. AI can be switched off; detection, grouping, deploy correlation, fix packets and verification still work.

You run it yourself. There is no hosted version, no paid tier and no account to register. Website: [uptime.ishmam.im](https://uptime.ishmam.im)

## Install

You need Docker with Compose v2.20 or later.

```bash
git clone https://github.com/ishm6m/uptime.git
cd uptime
sh scripts/setup.sh      # writes .env with generated secrets
docker compose up -d --build
```

Open http://localhost:3000 and create the first account. Sign-up then closes. For HTTPS, backups, upgrades, removal and running without Docker, see [docs/SELF_HOSTING.md](docs/SELF_HOSTING.md).

## Try it without Docker

With Node.js 22 or later:

```bash
npm install
npm run dev
```

Open http://localhost:3000, create an account, and either add your app or click **Explore with demo data** (a sample project clearly marked DEMO). No database setup is needed: without `DATABASE_URL`, Uptime uses embedded PGlite in `.data/` and runs the worker in-process.

### From sign-up to a verified fix

Dashed steps are optional. Sentry and HTTP checks open issues. Vercel adds deploy history and starts verification when a fix ships.

```mermaid
flowchart LR
  subgraph setup["1. Set up once"]
    direction TB
    account["Create an account<br/>and workspace"] --> github["Connect GitHub"]
    github --> project["Add your app<br/>and production URL"]
    project --> signals["Connect Sentry, Vercel<br/>and HTTP checks"]
    signals --> extras["Add an AI model<br/>and coding agent"]
  end
  subgraph use["2. When something breaks"]
    direction TB
    issue["Uptime opens<br/>one issue"] --> review["Review the evidence<br/>and AI diagnosis"]
    review --> fix["You or your agent<br/>fix and deploy"]
    fix --> report["Report the fix<br/>in the app or by MCP"]
    report --> verified["Uptime verifies it<br/>or reopens the issue"]
  end
  setup --> use
  classDef default fill:none,stroke:#8b949e
  classDef optional fill:none,stroke:#8b949e,stroke-dasharray:5 4
  classDef area fill:none,stroke:#8b949e
  class github,extras optional
  class setup,use area
```

The same checklist appears in the app after sign-up. New projects get an HTTP check every 5 minutes unless you untick it.

## Connect your coding agent

```bash
claude mcp add --transport http uptime https://uptime.example.com/api/mcp \
  --header "Authorization: Bearer $UPTIME_TOKEN"
```

Eight tools: `list_projects`, `get_project_health`, `list_open_issues`, `get_issue_details`, `get_deployment_history`, `get_fix_packet`, `create_investigation`, `report_fix_result`. See [docs/MCP.md](docs/MCP.md).

## Integrations

| Source | How | Access needed |
| --- | --- | --- |
| GitHub | [Connect GitHub button](docs/SELF_HOSTING.md#connect-github-button), or a fine-grained token | Contents + Metadata read; Issues write, used only when you create an issue |
| Sentry | Internal integration webhook (HMAC-SHA256) | Issue & Event read. The token is optional, but needed for stack traces and, on most Sentry plans, to verify fixes |
| Vercel | Account/team webhook (HMAC-SHA1), which needs a Vercel Pro or Enterprise plan | Read token to load deployments by hand: optional with the webhook, needed on the free plan |
| HTTP checks | Probes from the Uptime server | None |

Setup steps are shown in the app and in [docs/INTEGRATION_ARCHITECTURE.md](docs/INTEGRATION_ARCHITECTURE.md). The GitHub and Vercel integrations have not been confirmed with real accounts yet.

## Architecture

One TypeScript codebase, two processes and one Postgres database. The web process takes requests; the worker does everything slow or scheduled. They share the code in `src/lib` and communicate only through Postgres.

### System overview

```mermaid
flowchart TB
  app["Your production app"]
  providers["Sentry: errors<br/>Vercel: deploys"]
  people["You, in a browser"]
  agent["Coding agent"]

  subgraph web["Web process"]
    hooks["Webhooks<br/>check signature"]
    dash["Dashboard<br/>issues, activity, Ask"]
    mcp["MCP server<br/>8 tools"]
  end

  db[("Postgres<br/>events, issues,<br/>job queue")]

  subgraph worker["Worker process"]
    checks["HTTP checks"]
    verify["Verification"]
    diagnose["Diagnosis"]
  end

  model["AI model<br/>cloud or local"]
  gh["GitHub<br/>recent commits"]

  app --> providers -- signed webhook --> hooks
  people --> dash
  agent -- API token --> mcp
  hooks --> db
  dash <--> db
  mcp <--> db
  db <--> checks
  db <--> verify
  db <--> diagnose
  app <-- HTTP probe --> checks
  diagnose -. redacted evidence .-> model
  gh -.-> diagnose
  classDef default fill:none,stroke:#8b949e
  classDef optional fill:none,stroke:#8b949e,stroke-dasharray:5 4
  classDef area fill:none,stroke:#8b949e
  class model,gh optional
  class web,worker area
```

Dashed parts are optional. Left out to keep it readable: the web process also calls the model (Ask) and GitHub (connecting, reading commits for an agent's fix packet, creating an issue when you click Create). The worker can also pull deployments from Vercel and stack traces from Sentry if you add a token.

**There are no outbound notifications yet.** Uptime doesn't send email, Slack or Discord messages. Changes show up in the dashboard, and your agent can read them over MCP.

More detail: [system architecture](docs/SYSTEM_ARCHITECTURE.md), [database schema](docs/DATABASE_SCHEMA.md), [decisions](docs/DECISIONS.md).

### Issue lifecycle

Uptime calls an incident an *issue*. Rounded boxes are the statuses stored in the database; square boxes are work. Without AI, an issue stays `new` until someone picks it up.

```mermaid
flowchart TB
  signal["Error event, or<br/>2 failed checks"]
  new(["new"])
  ai["AI diagnosis<br/>cited facts, hypotheses"]
  open(["open"])
  investigating(["investigating"])
  progress(["fix_in_progress"])
  watch["Watch production<br/>30 minutes or longer"]
  resolved(["resolved, verified"])
  reopened(["reopened"])

  signal -- dedupe, group, link deploy --> new
  new --> ai --> open
  open -- person or agent reviews --> investigating
  investigating -- fix reported --> progress
  progress -- fix is live --> watch
  watch -- confirmed gone, checks pass --> resolved
  watch -- not enough evidence --> progress
  watch -- error is back --> reopened
  resolved -- error is back --> reopened
  reopened -- diagnosed and reviewed again --> investigating
  classDef default fill:none,stroke:#8b949e
  classDef optional fill:none,stroke:#8b949e,stroke-dasharray:5 4
  classDef area fill:none,stroke:#8b949e
  class ai optional
```

| Who | What they do |
| --- | --- |
| **Uptime, by rule** | Groups events, sets severity, links the deploy, builds the fix packet, and decides `verified`. No model is involved. |
| **AI, if enabled** | Explains the issue when it is new, when it returns, or when someone asks. It never sets severity or marks an issue resolved. |
| **You or your agent** | Investigate, fix, deploy and report. You can also acknowledge, ignore, reopen or resolve an issue by hand. A manual resolve is labelled `manual`, never `verified`. |

The diagram shows the usual path. Three exceptions: a fix can be reported from any status except `ignored`; when a failing HTTP check recovers, verification starts without a fix report; and if a check is failing when the window ends, Uptime waits for it, up to a day. Silence alone is never a pass: if the source of the error cannot confirm that it stopped, the result is `inconclusive` and the issue stays open. The window is 30 minutes by default and longer for errors that occur rarely. See [every transition](docs/DATABASE_SCHEMA.md#6-issue-lifecycle) and [how AI output is checked](docs/AI_ARCHITECTURE.md).

## Extending Uptime

Start with [CONTRIBUTING.md](CONTRIBUTING.md) for setup, checks, the code map and the rules for tenant data and secrets. Then go to the part you want to change:

| I want to change… | Start here | Also update |
| --- | --- | --- |
| How events become issues | [`src/lib/ingest.ts`](src/lib/ingest.ts) | [`tests/webhooks.test.ts`](tests/webhooks.test.ts) |
| Issue statuses or verification | [`src/lib/issues.ts`](src/lib/issues.ts), [`src/lib/verify.ts`](src/lib/verify.ts) | [`tests/journeys.test.ts`](tests/journeys.test.ts) |
| HTTP monitoring | [`src/lib/checks.ts`](src/lib/checks.ts) | [`tests/checks-jobs.test.ts`](tests/checks-jobs.test.ts) |
| What the AI sees or says | [`evidence.ts`](src/lib/ai/evidence.ts), [`prompts.ts`](src/lib/ai/prompts.ts), [`schemas.ts`](src/lib/ai/schemas.ts) in [`src/lib/ai`](src/lib/ai) | The guards in [`diagnose.ts`](src/lib/ai/diagnose.ts) |
| Dashboard screens | [`src/app/app`](src/app/app), [`src/components`](src/components) | [`src/app/actions.ts`](src/app/actions.ts) for anything that writes |

**Add a signal source.** Write a module like [`sentry.ts`](src/lib/integrations/sentry.ts) that verifies the signature and returns `NormalizedEvent[]`. Grouping and diagnosis then work unchanged. Register it in [`integrations/index.ts`](src/lib/integrations/index.ts) (`Kind`, `KINDS`, `Inputs`, `connectIntegration`, `handleWebhook`), say in `errorEvidence` ([`verify.ts`](src/lib/verify.ts)) how the source confirms that an error stopped (until then its fixes end as `inconclusive`), add its form to [`integration-forms.tsx`](src/components/integration-forms.tsx) and the [integrations page](<src/app/app/(shell)/projects/[id]/integrations/page.tsx>), and add a migration, because the database only accepts known `integrations.kind` values.

**Add an AI provider.** Any OpenAI-compatible endpoint already works without code. For another API, add a case in [`providers.ts`](src/lib/ai/providers.ts), list it in [`settings.ts`](src/lib/ai/settings.ts) and the [settings form](src/components/settings-forms.tsx), and add a migration for `ai_providers.kind`.

**Add an MCP tool.** Call `registerTool` in [`mcp/server.ts`](src/lib/mcp/server.ts) and reuse a function from `src/lib`. Tools must not deploy or push code.

**Add a background job.** Add the kind to `JobKind` in [`jobs.ts`](src/lib/jobs.ts) and a case in [`runner.ts`](src/worker/runner.ts).

## Stack

Next.js 16 (App Router), React 19, TypeScript, Postgres with row-level security (PGlite for development and tests), a Postgres-backed job queue, zod, and the official MCP TypeScript SDK. No other services are required. The website is a static export in [`website/`](website).

## Documentation

- [Self-hosting](docs/SELF_HOSTING.md): install, HTTPS, backup, upgrade, uninstall
- [Coding agents (MCP)](docs/MCP.md)
- [Product](docs/PRODUCT_ARCHITECTURE.md) (what it does and for whom)
- [System architecture](docs/SYSTEM_ARCHITECTURE.md)
- [Database schema](docs/DATABASE_SCHEMA.md)
- [AI architecture](docs/AI_ARCHITECTURE.md)
- [Integrations](docs/INTEGRATION_ARCHITECTURE.md)
- [Roadmap](docs/ROADMAP.md) · [Changelog](CHANGELOG.md) · [Releasing](docs/RELEASING.md)
- [Decisions](docs/DECISIONS.md)
- [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Code of conduct](CODE_OF_CONDUCT.md)

## Development

```bash
npm run typecheck && npm run lint && npm test
```

## License

MIT, see [LICENSE](LICENSE).
