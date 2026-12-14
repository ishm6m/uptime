# Product

> **Your AI-built software, looked after.**

## 1. Vision

Applications built with AI coding agents ship fast and break quietly. Uptime is the open-source maintenance workspace that sits between production signals (Sentry, Vercel, HTTP checks, GitHub) and the coding agent that will fix the problem (Claude Code, Codex). It moves a user through **Detect → Understand → Investigate → Fix → Verify** without making them a part-time SRE.

Uptime **integrates, it does not replace**. Sentry stays the error store, Vercel stays the deploy system, GitHub stays the code host. Uptime keeps a thin, normalized copy of the events it needs to reason about an issue and links back to the source of truth.

## 2. Target audience

Uptime is built for solo founders, indie hackers, and 1–5 person teams who build with Claude Code or Codex, deploy on Vercel, use Sentry (or nothing), and have no on-call rotation.

We deliberately do **not** target enterprises with existing observability stacks (Datadog, PagerDuty). Their problem is volume and routing; ours is comprehension and hand-off.

## 3. Personas

| Persona | Situation | What they need from Uptime |
|---|---|---|
| **Maya, solo founder** | Built a SaaS with Claude Code over 6 weeks. Gets a "your checkout is broken" email from a customer. | One screen saying *what* broke, *since when*, *which deploy*, and a paste-able brief for Claude Code. |
| **Dev, indie hacker with 4 side projects** | Each project on Vercel + Sentry free tier. Checks dashboards rarely. | A single "is anything on fire?" view across projects, with honest *unknown* states. |
| **Priya, 3-person startup tech lead** | Reviews agent-written PRs. Wants to know if a fix actually worked. | Verification: a fix is only "resolved" once production evidence says so. |
| **Sam, privacy-conscious self-hoster** | Cannot send stack traces to a third-party LLM. | Docker Compose + Ollama, nothing leaves the box. |

## 4. Core problems

1. **Fragmented context.** Error in Sentry, deploy in Vercel, commit in GitHub, agent in the terminal. The human is the integration layer.
2. **Opaque errors.** Stack traces are unreadable to many AI-native builders.
3. **Poor agent hand-off.** Pasting a raw error into Claude Code gives the agent no deployment, frequency, or history context.
4. **False "fixed".** A fix merged ≠ a fix working. Nobody checks.
5. **Vendor lock-in for AI.** Production errors are sensitive, so the choice of model, or of none, should be yours.

## 5. Jobs to be done

- *When* production breaks, *I want* to know what broke and whether it matters, *so that* I can decide to act now or later.
- *When* I decide to fix something, *I want* to hand my coding agent everything it needs, *so that* it doesn't guess.
- *When* I ship a fix, *I want* Uptime to watch production and tell me if it worked, *so that* I don't learn from a customer.
- *When* I evaluate tools, *I want* to keep my data and my model choice, *so that* I'm not locked in.

## 6. Core use cases

1. Connect a project (repo + production URL + Sentry + Vercel) in under 10 minutes.
2. See health across all projects at a glance, with honest *Unknown*/*Not configured* states.
3. Receive a Sentry error → deduplicated into an issue → diagnosed once → explained.
4. Ask questions about a project ("what changed after the last deploy?") answered from stored evidence only.
5. Generate a **fix packet** (markdown brief) for a coding agent, or let the agent pull it over MCP.
6. Create a GitHub issue from an Uptime issue (explicit click).
7. Agent reports a fix → next deploy → observation window → verified, reopened, or not enough evidence.

## 7. User journeys

```mermaid
journey
  title Maya: from customer complaint to verified fix
  section Detect
    Sentry webhook arrives: 3: Uptime
    Issue grouped & severity set: 4: Uptime
  section Understand
    Opens issue, reads diagnosis: 5: Maya
    Sees "started after deploy a1b2c3": 5: Maya
  section Investigate / Fix
    Asks Claude Code to fix via MCP fix packet: 5: Maya
    Claude Code reports fix result: 4: Claude Code
  section Verify
    Vercel deploy lands: 4: Uptime
    30-min window, Sentry confirms no recurrence, checks green: 5: Uptime
    Issue marked "Verified resolved": 5: Maya
```

**Onboarding:** sign up → create workspace → connect GitHub (one button, choose repositories) → create project (pick repository, production URL) → connect Sentry and/or Vercel (copy webhook URL + secret) → add HTTP check → *Run first check* → land on project overview with real first result.

## 8. What it does

| ID | Capability |
|---|---|
| F1 | Email/password accounts; sessions; sign-out. |
| F2 | Workspaces with owner/admin/member roles; all data workspace-scoped. |
| F3 | Projects with production URL, repository, integrations, checks. |
| F4 | GitHub: connect an account with a button (GitHub App) or a token, read repo + commits, create issue on explicit user action. |
| F5 | Sentry: signed webhooks (issue + error resources), optional API pull of latest event stack trace. |
| F6 | Vercel: signed deployment webhooks, optional API sync of recent deployments. |
| F7 | HTTP checks: URL, interval (≥60 s), expected status, timeout, optional body substring. |
| F8 | Unified ingestion pipeline: verify → validate → normalize → dedupe → store → group → enqueue. |
| F9 | Issue state machine with verified vs. manual resolution. |
| F10 | AI diagnosis with structured output, evidence, confidence, missing info. Only on new/materially changed/explicit. |
| F11 | Ask-a-question investigation grounded in stored project data. |
| F12 | Fix packet generation (markdown + JSON). |
| F13 | MCP server (8 tools) authenticated by workspace API tokens. |
| F14 | BYOK: OpenAI, Anthropic, Gemini, OpenAI-compatible; Ollama with model discovery; test connection; default model; usage tracking. |
| F15 | Workspace setting to disable AI entirely. |
| F16 | Audit log of consequential actions. |
| F17 | Demo data generator clearly labelled and deletable. |

## 9. Qualities

- **Security:** workspace isolation enforced in the database (RLS), encrypted secrets, signed webhooks, CSRF-safe mutations, rate limits. See [system architecture](SYSTEM_ARCHITECTURE.md).
- **Honesty:** never render fabricated monitoring data; demo data carries a visible label; unknown is a first-class state.
- **Cost:** ≤1 LLM call per new issue by default; zero LLM calls for repeated occurrences.
- **Self-host:** one `docker compose up`; no paid dependency; AI can run locally with Ollama.
- **Reliability:** webhooks are idempotent; jobs retry with backoff and dead-letter after 5 attempts.

## 10. Not included

Email/Slack/Discord notifications (in-app activity only) · Supabase/Railway/Cloudflare/AWS integrations · autonomous agents that edit code · automated PRs · SSO · billing · log ingestion · APM/tracing · status pages.
