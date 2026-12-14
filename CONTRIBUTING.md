# Contributing

Thanks for helping. Uptime is small on purpose: please open an issue to discuss larger changes before writing them.

## Setup

Requirements: Node.js 22+ and npm. Docker is optional.

```bash
npm install
npm run dev          # http://localhost:3000, embedded PGlite database in .data/
```

Without `DATABASE_URL` Uptime uses PGlite (Postgres compiled to WASM) and runs the background worker inside the web process. Nothing else is needed. Delete `.data/` to start over.

To develop against real Postgres:

```bash
export DATABASE_URL=postgres://user:pass@localhost:5432/uptime
npm run build:worker && npm run worker   # in a second terminal
```

## Checks

```bash
npm run typecheck
npm run lint
npm test             # vitest on an in-memory PGlite database
npm run test:pg      # the same suite through the node-postgres driver (pglite-socket)
```

To use a real Postgres, run `TEST_DATABASE_URL=postgres://… npx vitest run --no-file-parallelism`. **This erases that database.** CI runs all of these, installs Uptime with Docker Compose from scratch, and upgrades an install of the previous version that has data (`scripts/upgrade.sh`).

Tests never call real third-party APIs or AI providers: fetch is stubbed, and AI tests use local fake servers or the mock provider.

## Code map

| Path | What |
| --- | --- |
| `migrations/` | SQL migrations, including row-level security policies |
| `src/lib/db` | Postgres/PGlite access, `withWorkspace` (RLS) and `asSystem` |
| `src/lib/ingest.ts` | Event normalization → dedupe → issue grouping → deploy correlation |
| `src/lib/issues.ts`, `src/lib/verify.ts` | Issue lifecycle; fix verification |
| `src/lib/integrations/` | GitHub, Sentry and Vercel clients and webhook handling |
| `src/lib/ai/` | Provider adapters, evidence, prompts, guards, fix packets |
| `src/lib/mcp/` | MCP server and HTTP transport |
| `src/worker/` | Job runner (diagnoses, checks, verification, syncs) |
| `src/app/` | Next.js pages, server actions and API routes |
| `website/` | The public website: a static export with the landing page and these docs. `npm run site:dev` to work on it |
| `docs/` | Architecture and decisions |

"Extending Uptime" in the README shows where to add an integration, an AI provider, an MCP tool or a job.

## Rules of the road

- Never show data Uptime did not receive. Empty states stay empty; demo data is labelled `is_demo`.
- Workspace data is only read inside `withWorkspace` (or the `tx(ctx, …)` helper). `asSystem` is for webhooks, the worker and lookups that must cross workspaces, and needs a comment explaining why.
- Do not call `withWorkspace`/`asSystem` inside another transaction callback: PGlite has a single connection and will deadlock.
- AI output is untrusted: validate it with zod and keep the guards in `src/lib/ai/diagnose.ts`.
- New integration credentials must be encrypted with `encrypt()` and never returned to the client.
- Record architectural decisions in `docs/DECISIONS.md`.

## Pull requests

- Keep PRs focused and include tests for behaviour changes.
- Describe how you verified the change.
- By contributing you agree that your contribution is licensed under the MIT license.
