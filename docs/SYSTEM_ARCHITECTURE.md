# System architecture

## 1. High-level architecture

One TypeScript codebase, two processes, one database. No Redis, no queue service, no microservices (ADR-001, ADR-003).

```mermaid
flowchart LR
  subgraph Ext[External services]
    S[Sentry] -- signed webhook --> W
    V[Vercel] -- signed webhook --> W
    G[GitHub API]
    LLM[(LLM provider<br/>OpenAI / Anthropic / Gemini /<br/>OpenAI-compatible / Ollama)]
  end
  subgraph App[Uptime web process · Next.js]
    UI[React UI<br/>server components + server actions]
    API[Route handlers<br/>/api/*]
    W[Webhook ingress<br/>/api/webhooks/:source/:integrationId]
    MCP[MCP endpoint<br/>/api/mcp]
  end
  subgraph Worker[Uptime worker process]
    J[Job runner<br/>SKIP LOCKED]
    C[Check scheduler]
  end
  DB[(PostgreSQL<br/>RLS per workspace)]
  Agent[Claude Code / Codex] -- Bearer token --> MCP
  UI & API & W & MCP --> DB
  J & C --> DB
  J --> LLM
  UI -- Ask --> LLM
  J --> G
  C -- HTTP GET --> Prod[User's production URL]
  API --> G
```

## 2. Component responsibilities

| Component | Path | Responsibility |
|---|---|---|
| UI | `src/app`, `src/components` | Rendering only. Reads via `src/lib/*` services, mutates via server actions. |
| Route handlers | `src/app/api` | HTTP boundary for webhooks, MCP, health and the GitHub connect callback. |
| Domain services | `src/lib/*` | All business logic: auth, workspaces, ingestion, issues, AI, integrations. UI-free and unit-testable. |
| DB layer | `src/lib/db` | Connection (pg or PGlite), migrations, `withWorkspace()` / `asSystem()` transaction helpers. |
| Worker | `src/worker` | Polls `jobs`, runs scheduled checks, verification, diagnosis, syncs. |
| MCP server | `src/lib/mcp` | Tool definitions over the same services, exposed at `/api/mcp` (Streamable HTTP). |

## 3. Frontend architecture

- Next.js App Router. Pages are **server components** that call domain services directly within `withWorkspace(...)` — no client data-fetching layer, no global state library.
- Mutations are **server actions** (Next verifies `Origin` against `Host` → CSRF protection) that re-check the session and workspace role every time.
- Client components only where interaction needs it (copy buttons, AI ask box, provider test). Plain CSS with design tokens (`src/app/globals.css`); no CSS framework.
- `login` and `signup` live in `src/app`; the signed-in workspace is `src/app/app`. Every page renders per request, so its scripts carry a Content-Security-Policy nonce (`src/proxy.ts`).
- The public website (landing page and these documents) is a separate static export in `website/`. It is not part of the Docker image.

## 4. Backend architecture

Layered, in-process:

```
route handler / server action  →  service (src/lib/<domain>)  →  db helpers  →  Postgres
                                         ↘ adapters (src/lib/integrations/*, src/lib/ai/providers.ts) → external HTTP
```

Adapters take an injectable `fetch` so tests run against fakes, never the network.

## 5. Data flow & event ingestion pipeline

```mermaid
sequenceDiagram
  participant P as Provider (Sentry/Vercel)
  participant H as Webhook handler
  participant DB as Postgres
  participant Q as jobs table
  participant Wk as Worker
  P->>H: POST /api/webhooks/sentry/:integrationId (raw body + signature)
  H->>DB: load integration (system role), decrypt webhook secret
  H->>H: HMAC verify (timing-safe) → 401 on mismatch
  H->>H: zod-validate payload → 400 on invalid
  H->>H: normalize → NormalizedEvent
  H->>DB: INSERT event ON CONFLICT (workspace, source, external_id) DO NOTHING
  alt duplicate
    H-->>P: 200 {duplicate:true}
  else new
    H->>DB: upsert issue by (project, fingerprint) / upsert deployment
    H->>Q: enqueue diagnose (only if issue new / regressed)
    H-->>P: 202
    Wk->>Q: claim job (FOR UPDATE SKIP LOCKED)
    Wk->>DB: build evidence → call model → store diagnosis
  end
```

Steps: receive → verify → validate → normalize → associate (integration row carries workspace+project) → dedupe (unique constraint) → store → update issue → trigger analysis (deterministic rule) → activity feed entry.

**Deterministic first.** Fingerprint = provider issue id when available (Sentry groups already), else `sha1(type + normalized message + top in-app frame)`. AI is enqueued only when: issue created, issue reopened/regressed, or user/agent explicitly requests diagnosis.

## 6. AI analysis pipeline

```mermaid
flowchart LR
  I[Issue] --> E[Evidence builder<br/>issue, sample events, stack,<br/>deploys ±24h, commits, history, checks]
  E --> R[Redactor<br/>secrets, tokens, emails]
  R --> P[Prompt: system rules +<br/>&lt;evidence&gt; JSON as untrusted data]
  P --> M[Model adapter]
  M --> Z[zod validate DiagnosisSchema]
  Z -- invalid --> RT[1 repair retry] --> Z
  Z -- valid --> S[(diagnoses)]
  Z -- still invalid --> F[(diagnosis status=failed, raw kept)]
```

Details in `AI_ARCHITECTURE.md`.

## 7. Integration architecture

Each integration is a row in `integrations` (kind, project, non-secret config, encrypted secrets) plus an adapter module that verifies and normalizes its webhooks. Details in `INTEGRATION_ARCHITECTURE.md`.

## 8. MCP architecture

- Official `@modelcontextprotocol/sdk`, `McpServer` + `WebStandardStreamableHTTPServerTransport` in **stateless** mode at `POST /api/mcp`.
- Auth: `Authorization: Bearer upt_…` workspace API token (hashed at rest, SHA-256). Each request builds a server bound to that token's workspace; every tool runs inside `withWorkspace(tokenWorkspace)` so RLS applies.
- Tools validate input with zod, return `structuredContent` matching a declared `outputSchema`, and write `audit_logs` for state-changing tools (`create_investigation`, `report_fix_result`).
- MCP tools **cannot** deploy, push code, or change provider settings. The coding agent's own permission system governs code changes.

## 9. Background jobs

`jobs` table: `kind, payload, run_at, attempts, max_attempts, status (queued|running|done|dead), last_error, locked_until`.

- Claim: `UPDATE jobs SET status='running', locked_until=now()+interval '5 min' WHERE id = (SELECT id FROM jobs WHERE status='queued' AND run_at<=now() ORDER BY run_at FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *`.
- Failure → `attempts+1`, exponential backoff (`30s · 2^attempts`), `dead` after `max_attempts` (default 5). Dead jobs stay in the table with their last error, which the worker also logs.
- Stuck `running` jobs past `locked_until` are re-queued.
- A running job renews its lock every minute, so a slow model call is not started twice. A job whose worker died in its last attempt becomes `dead`. A diagnosis or verification that gave up is recorded on the issue.
- Lanes: each worker runs three for `run_check`, one for verification and pruning, one for `diagnose_issue`, `fetch_sentry_event` and `sync_vercel`. A slow model cannot delay monitoring.
- Kinds: `diagnose_issue`, `run_check`, `verify_issue`, `sync_vercel`, `fetch_sentry_event`, `prune_events`.
- Check scheduler: every tick, enqueue `run_check` for enabled checks whose `next_run_at <= now()`.
- With PGlite (single-process dev DB) the worker loop runs **inline** in the web process (`instrumentation.ts`); with Postgres it runs as a separate process.

## 10. Authentication & authorization

- **Users:** email + password (scrypt N=16384, per-user salt). Sessions: random 32-byte token in an `httpOnly; SameSite=Lax; Secure(prod)` cookie; only `sha256(token)` stored. 30-day expiry.
- **Roles:** `owner > admin > member`. Members read and triage; admins manage integrations, AI, tokens and members; only owners can grant the owner role or change an owner or admin. A workspace always keeps one owner.
- **API tokens:** `upt_` + 32 random bytes (base64url); stored as SHA-256; shown once; workspace-scoped; revocable; `last_used_at` tracked.
- **Sign-up:** open for the first account, then closed unless `UPTIME_ALLOW_SIGNUP=true`. The operator creates accounts and resets passwords with the worker's `set-password` command.

## 11. Security boundaries

| Boundary | Control |
|---|---|
| Browser → app | Session cookie, server-action Origin check, zod on every form, rate limit on auth routes |
| Tenant ↔ tenant | Postgres RLS on every workspace table; app queries run as role `uptime_app` with `app.workspace_id` set per transaction |
| Provider → webhook | Per-integration secret, HMAC verify over raw body, `timingSafeEqual`, 1 MB body cap |
| App → secrets at rest | AES-256-GCM with `UPTIME_ENCRYPTION_KEY`, versioned ciphertext (`v1:`) |
| App → LLM | Redaction, evidence wrapped as untrusted data, no credentials in context, AI kill-switch per workspace |
| Agent → MCP | Bearer token, workspace-bound, read-mostly tools, audit log |
| Worker → user URLs | HTTP checks block private and loopback addresses unless `UPTIME_ALLOW_PRIVATE_CHECKS=true` (SSRF) |
| App → AI and Sentry URLs | Private addresses blocked except `UPTIME_PRIVATE_PROVIDER_HOSTS`; redirects not followed |
| Page → scripts | Nonce-based Content-Security-Policy; HSTS when served over https |

## 12. Deployment architecture

```mermaid
flowchart TB
  subgraph compose[docker compose]
    web[web :3000<br/>node server.js] --> pg[(postgres:16<br/>volume pgdata)]
    worker[worker<br/>node worker.mjs] --> pg
    migrate[migrate<br/>one-shot] --> pg
  end
  ollama[(Ollama on host<br/>host.docker.internal:11434)] -.optional.- worker
  ollama -.optional.- web
```

Same image for web, worker, and migrate (different commands). It also runs on any container host with your own Postgres.

## 13. Self-hosting architecture

- `docker compose up -d` → Postgres + migrate + web + worker. Health checks on Postgres (`pg_isready`), web (`/api/health`) and worker (a file it touches between jobs).
- `scripts/setup.sh` writes the required settings: `UPTIME_ENCRYPTION_KEY`, `POSTGRES_PASSWORD` and `UPTIME_PUBLIC_URL`. Everything else is optional.
- Zero-Docker dev: `npm run dev` uses PGlite in `./.data/pglite` and the inline worker.
- Optional Ollama: run it on the host and reach it via `host.docker.internal`.

## 14. Failure handling

| Failure | Behaviour |
|---|---|
| Invalid signature | 401, logged with integration id (not payload) |
| Malformed payload | 400, recorded in `integrations.last_error` |
| Duplicate delivery | 200 `{duplicate:true}`, no side effects |
| LLM timeout/error | retried by job backoff; after max attempts diagnosis `failed` with reason shown in UI |
| LLM invalid JSON | one repair retry, then `failed` (no hallucinated fallback) |
| Provider API 401 | integration `status=error`, UI shows *Reconnect* |
| Provider 429 | honour `Retry-After`, re-enqueue |
| Worker crash | `running` jobs re-queued after `locked_until` |
| DB unavailable | `/api/health` returns 503 and Compose marks `web` unhealthy; it recovers when the database does |

## 15. Scalability

Built for one team or a small group per server; it has not been load tested. Scale path, in order: (1) more worker replicas (SKIP LOCKED makes this safe), (2) partition `events` by month, (3) read replicas for dashboards, (4) only then a dedicated queue. Webhook handlers do constant work and defer everything else to jobs.
