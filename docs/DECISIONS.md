# Decisions

## ADR-001 — Modular monolith on Next.js
- **Context:** Small team, must self-host easily, needs UI + API + webhooks + MCP.
- **Options:** (a) Next.js full-stack; (b) separate SPA + API server; (c) microservices.
- **Decision:** (a) one Next.js app + one worker entrypoint from the same codebase/image.
- **Reasoning:** One language, one build, one image. Server components remove a client data layer. Microservices add ops cost with no benefit at this scale.
- **Consequences:** Must keep business logic in `src/lib` (framework-free) so the worker and MCP reuse it.

## ADR-002 — PostgreSQL with RLS; PGlite for dev/tests
- **Context:** Workspace isolation must be enforced, not just coded; contributors may not have Docker.
- **Options:** SQLite; Postgres only; Postgres + PGlite.
- **Decision:** Postgres in production/Docker; PGlite (Postgres compiled to WASM) when `DATABASE_URL` is unset. Same SQL migrations.
- **Reasoning:** RLS is a Postgres feature; PGlite gives the same semantics with zero install (verified with a spike: non-owner role + policy filters cross-workspace rows).
- **Consequences:** PGlite is single-connection: dev runs the worker inline. Production must use real Postgres.

## ADR-003 — Postgres-backed job queue, no Redis
- **Options:** BullMQ+Redis; Workflow SDK; pg table with `SKIP LOCKED`.
- **Decision:** `jobs` table with `FOR UPDATE SKIP LOCKED`, backoff, dead-letter status.
- **Reasoning:** Workloads are tiny (hundreds of jobs/min); one fewer service for self-hosters; transactional enqueue with the event insert.
- **Consequences:** Not built for >1k jobs/s; revisit if that happens.

## ADR-004 — Own auth (scrypt + DB sessions)
- **Options:** Auth.js/Better Auth; Clerk/Supabase Auth (hosted); own.
- **Decision:** Own minimal email/password with hashed session tokens.
- **Reasoning:** Hosted auth breaks self-hosting; libraries add a schema and config surface larger than the ~150 lines needed. OAuth sign-in isn't required.
- **Consequences:** We own password reset and must keep it reviewed. There is no email service, so the operator resets passwords with the worker's `set-password` command. Rate limits on auth endpoints.

## ADR-005 — Fetch-based model adapters, no vendor SDKs / AI frameworks
- **Options:** Vercel AI SDK; LangChain; vendor SDKs; thin fetch adapters.
- **Decision:** Thin adapters per wire protocol (OpenAI-compatible covers OpenAI, Ollama, LM Studio, vLLM; plus Anthropic, Gemini, mock).
- **Reasoning:** We need only one non-streaming JSON completion call. Adapters are short, testable with injected fetch, and make BYOK/local identical code paths.
- **Consequences:** Streaming/tool-calling will need adapter work when the chat UX needs it.

## ADR-006 — Deterministic evidence assembly instead of agentic tool-calling
- **Context:** Diagnosis must be grounded and cheap; small local models are poor at tool use.
- **Decision:** Code gathers evidence; the model only reasons over it; post-validation guards enforce honesty (citations, deployment correlation, confidence caps).
- **Consequences:** The model cannot fetch more data mid-reasoning; it reports `missing_information` instead, which is surfaced to the user.

## ADR-007 — Pasted credentials (fine-grained PAT, webhook secrets) instead of OAuth
- **Status:** GitHub part superseded by ADR-012; pasted tokens remain as an alternative.
- **Context:** GitHub OAuth Apps only offer coarse scopes (`repo` = full read/write to all private repos), violating least privilege. GitHub Apps and Vercel Integrations need per-instance registration, which every self-hoster would have to repeat.
- **Decision:** GitHub fine-grained PAT scoped to one repo (Issues:write optional); Sentry internal integration; Vercel webhook secret + optional token.
- **Reasoning:** Least privilege, works identically for self-host, user retains full control (revoke anytime at the provider).
- **Consequences:** Slightly more setup steps; onboarding explains each permission.

## ADR-008 — AES-256-GCM application-level encryption for secrets
- **Decision:** Encrypt every credential with a key from `UPTIME_ENCRYPTION_KEY`; ciphertext prefixed `v1:` for rotation.
- **Reasoning:** Works on any Postgres, including self-hosted; DB dumps don't leak secrets.
- **Consequences:** Losing the key = re-entering credentials. Documented.

## ADR-009 — Stateless Streamable HTTP MCP with workspace API tokens
- **Options:** stdio binary per user; HTTP with OAuth; HTTP with bearer tokens.
- **Decision:** `/api/mcp` stateless Streamable HTTP, bearer `upt_` token.
- **Reasoning:** Claude Code and Codex both support remote HTTP MCP with headers; no local install. MCP OAuth would add an authorization server.
- **Consequences:** Tokens must be stored by the user in their agent config; we show them once and support revocation.

## ADR-010 — Verified resolution is computed, never asserted
- **Decision:** `resolved+verified` only from the `verify_issue` job, and only with positive evidence: the source of the error confirms that it did not come back during the observation window, and checks pass. Missing evidence is `inconclusive`, never a pass. Manual resolve is stored as `resolution='manual'` and shown differently. Sentry "resolved" is informational.
- **Consequences:** Sentry sends `error` webhooks only on Business and Enterprise plans. On other plans silence means nothing, so verifying needs the (free) auth token. The note lists the signals that were used, or what is missing.

## ADR-011 — Plain CSS with design tokens
- **Decision:** No CSS framework; tokens in `globals.css`, component classes co-located. A vendored MIT-licensed kit is used for illustrations on the website only.
- **Reasoning:** Small surface, full control over a restrained developer-tool aesthetic, no build plugins.
- **Consequences:** Hanken Grotesk (text) and Archivo expanded (tags) are under the SIL Open Font License. They are downloaded at build time and served by Uptime itself.

## ADR-012 — GitHub App for the "Connect GitHub" button
- **Context:** Creating and pasting a token per project was the slowest onboarding step.
- **Options:** OAuth App (`repo` scope is full read/write to every private repo); GitHub App with stored user tokens (they expire after 8 hours and need refresh rotation, and break when the person leaves); GitHub App with installation tokens.
- **Decision:** GitHub App, created per workspace from the Connect GitHub button with GitHub's manifest flow, or shared by the server through `GITHUB_APP_*`. The workspace's own app wins. Connections belong to the workspace and store only the installation id and the repositories the connecting user could see. One-hour tokens limited to one repository are created on demand. Pasted tokens remain as an alternative.
- **Reasoning:** Users choose repositories on GitHub and never copy a credential. An app private key opens every repository connected through it, so an app created by a workspace admin must not serve other workspaces.
- **Consequences:** The first connection in a workspace has one extra GitHub screen. The database holds encrypted app private keys. The app is public on GitHub, because private apps cannot be installed on organizations; its random name reveals nothing, and only installations listed for the connecting user are accepted. App permissions are the same for everyone, so Issues: write is requested up front, though issues are still created only after a previewed click, and appear as created by the app. Other workspace admins can use connected repositories. The repository list refreshes when someone reconnects, not live.

## ADR-013 — Self-hosted only, with a separate static website
- **Context:** Uptime should be free to run and free to publish. Operating it for other people would mean holding their credentials and production errors, plus a database, email, abuse handling and on-call.
- **Options:** (a) software people install themselves, with a static website; (b) a central multi-tenant service; (c) both.
- **Decision:** (a). The website and documentation are a static export in `website/`, which any free static host can serve. The app in `src/` contains only the product.
- **Reasoning:** Every feature already works on one machine with Docker. A static site has no server, database or secrets.
- **Consequences:** There is no demo server to try; `npm run dev` with demo data takes its place. Sentry and Vercel webhooks need a public address, which the person installing Uptime provides. Nothing prevents a hosted service later: workspaces are already isolated in the database.

## ADR-014 — Secure defaults for an unattended install
- **Decision:** Sign-up closes after the first account. Compose refuses to start without generated secrets and publishes the web port on this machine only. AI and Sentry addresses on private networks are refused except local model ports. The client IP comes from the connection itself unless the operator says how many proxies are in front.
- **Reasoning:** Most people never revisit the configuration, so the default has to be the safe one.
- **Consequences:** Behind a reverse proxy, `UPTIME_TRUSTED_PROXY_HOPS` must be set (the setup script does this for https addresses), otherwise everybody shares one sign-in limit.
