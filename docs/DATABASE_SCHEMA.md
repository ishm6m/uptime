# Database schema

PostgreSQL 15 or later (production; Docker Compose uses 16) and PGlite (dev & tests) run the **same** SQL migrations in `migrations/*.sql`, applied in order by `npm run migrate` and tracked in `schema_migrations`.

## 1. Entity relationships

```mermaid
erDiagram
  users ||--o{ sessions : has
  users ||--o{ workspace_members : joins
  workspaces ||--o{ workspace_members : has
  workspaces ||--o{ projects : owns
  workspaces ||--o{ api_tokens : issues
  workspaces ||--o{ ai_providers : configures
  workspaces ||--o{ audit_logs : records
  projects ||--o{ integrations : connects
  projects ||--o{ checks : monitors
  checks ||--o{ check_results : produces
  projects ||--o{ events : receives
  projects ||--o{ issues : groups
  projects ||--o{ deployments : ships
  issues ||--o{ events : "has occurrences"
  issues ||--o{ diagnoses : analysed_by
  issues ||--o{ investigations : investigated_by
  issues ||--o{ fix_reports : fixed_by
  deployments ||--o{ issues : "first seen after"
```

## 2. Tables

Global (no workspace column, accessed only via system role): `users`, `sessions`, `jobs`, `schema_migrations`, `rate_limits`.

Workspace-scoped (all have `workspace_id uuid not null` + RLS): everything else.

| Table | Key columns | Constraints / indexes |
|---|---|---|
| `users` | id, email, name, password_hash | `unique(lower(email))` |
| `sessions` | id = sha256(token), user_id, expires_at | idx(user_id) |
| `workspaces` | id, name, ai_enabled, observation_minutes | — |
| `workspace_members` | workspace_id, user_id, role | pk(workspace_id,user_id); role check in (owner,admin,member) |
| `api_tokens` | id, workspace_id, name, token_hash, prefix, last_used_at, revoked_at | `unique(token_hash)` |
| `projects` | id, workspace_id, name, production_url, repo_full_name, is_demo | idx(workspace_id) |
| `integrations` | id, workspace_id, project_id, kind, status, config jsonb, secrets_enc, webhook_secret_enc, last_sync_at, last_error | `unique(project_id, kind)`; kind in (github,sentry,vercel) |
| `github_apps` | workspace_id PK, slug, credentials_enc, created_at | the workspace's own GitHub App; absent when the shared one is used |
| `github_installations` | id, workspace_id, installation_id, account_login, repos jsonb, created_at, updated_at | `unique(workspace_id, installation_id)`; no credentials |
| `checks` | id, workspace_id, project_id, url, interval_seconds ≥ 60, expected_status, timeout_ms ≤ 30000, expected_text, enabled, next_run_at, last_ok | idx(next_run_at) where enabled |
| `check_results` | id, workspace_id, check_id, ok, status_code, latency_ms, error, created_at | idx(check_id, created_at desc) |
| `events` | id, workspace_id, project_id, issue_id, deployment_id, source, kind, external_id, fingerprint, title, message, level, environment, payload jsonb, occurred_at, received_at, is_demo | **`unique(project_id, source, external_id)`** (dedupe), idx(issue_id, occurred_at desc) |
| `issues` | id, workspace_id, project_id, fingerprint, title, message, culprit, stack, level, severity, status, resolution, verification, first_seen, last_seen, occurrences, environment, source, external_url, first_deployment_id, fix_reported_at, verify_after, resolved_at, github_issue_url, is_demo | **`unique(project_id, fingerprint)`**; status/severity/verification checks; idx(workspace_id, status, last_seen desc) |
| `deployments` | id, workspace_id, project_id, source, external_id, status, commit_sha, commit_message, branch, environment, url, author, created_at, ready_at, is_demo | `unique(project_id, source, external_id)`; idx(project_id, created_at desc) |
| `diagnoses` | id, workspace_id, issue_id, status, provider_kind, model, prompt_version, output jsonb, evidence jsonb, error, input_tokens, output_tokens, cost_usd, trigger, created_at | idx(issue_id, created_at desc) |
| `investigations` | id, workspace_id, issue_id, created_by, question, notes, created_at | — |
| `fix_reports` | id, workspace_id, issue_id, summary, commit_sha, pr_url, reported_by, created_at | — |
| `ai_providers` | id, workspace_id, kind, label, base_url, model, api_key_enc, key_hint, is_default, json_mode | partial unique(workspace_id) where is_default |
| `ai_usage` | id, workspace_id, provider_id, model, purpose, input_tokens, output_tokens, cost_usd, ok, created_at | idx(workspace_id, created_at) |
| `audit_logs` | id, workspace_id, actor_type, actor_id, action, target_type, target_id, meta jsonb, created_at | idx(workspace_id, created_at desc) |
| `jobs` | id, kind, workspace_id, payload jsonb, status, run_at, attempts, max_attempts, locked_until, last_error | idx(status, run_at) |

## 3. Workspace isolation & Row Level Security

Two database roles:

- **Owner/system** (the connection user): runs migrations, auth lookups, webhook routing, the job runner's claim step. Bypasses RLS as table owner.
- **`uptime_app`** (NOLOGIN, granted to the connection user): every user-facing and MCP query runs inside

```sql
BEGIN;
SET LOCAL ROLE uptime_app;
SELECT set_config('app.workspace_id', $1, true);
-- queries
COMMIT;
```

Each scoped table has:

```sql
ALTER TABLE <t> ENABLE ROW LEVEL SECURITY;
CREATE POLICY ws_isolation ON <t>
  USING (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid)
  WITH CHECK (workspace_id = nullif(current_setting('app.workspace_id', true), '')::uuid);
```

If `app.workspace_id` is unset or empty, the expression is NULL and **no rows match** — fail closed. The application *also* filters by workspace in queries; RLS is the backstop. `tests/isolation.test.ts` proves a workspace-A transaction cannot read or write workspace-B rows.

Membership is checked in code (`requireMember(user, workspaceId, role)`) before `withWorkspace` is entered.

## 4. Event storage

`events` holds the **normalized** event plus a trimmed `payload` (≤ 64 KB; large provider bodies truncated). Raw provider payloads are not stored in full — Sentry/Vercel remain the source of truth. Retention: `UPTIME_EVENT_RETENTION_DAYS` (default 30) enforced by a daily `prune_events` job; issues, diagnoses, and audit logs are kept until the project is deleted.

## 5. Integration credentials

`secrets_enc` and `webhook_secret_enc` hold AES-256-GCM ciphertext: `v1:<iv b64>:<tag b64>:<ciphertext b64>`. Key = `UPTIME_ENCRYPTION_KEY`. Decryption happens only inside adapters immediately before use. Credentials are never selected into UI/MCP responses (services return a `hasSecret: boolean` instead).

## 6. Issue lifecycle

```mermaid
stateDiagram-v2
  [*] --> new: first error event (Uptime)
  new --> open: diagnosis saved (AI) or acknowledged
  reopened --> open: acknowledged
  new --> investigating: investigation started
  open --> investigating: investigation started
  reopened --> investigating: investigation started
  new --> fix_in_progress: fix reported
  open --> fix_in_progress: fix reported
  investigating --> fix_in_progress: fix reported
  reopened --> fix_in_progress: fix reported
  resolved --> fix_in_progress: fix reported
  fix_in_progress --> resolved: verification passed (Uptime)
  fix_in_progress --> fix_in_progress: inconclusive, not enough evidence (Uptime)
  fix_in_progress --> reopened: error back while verifying (Uptime)
  resolved --> reopened: error back (Uptime) or reopened by hand
  ignored --> open: un-ignored
```

Not drawn, to keep it readable: any status except `resolved` and `ignored` can be resolved by hand (`resolution=manual`) or ignored. Opening an issue page does not change its status. An ignored issue keeps counting events but is not reopened or diagnosed. When a failing HTTP check recovers, verification starts from any status except `resolved` and `ignored`, without a fix report.

`verification`: `none → pending → passed | failed | inconclusive`. Pending starts when a fix is reported **and** a successful production deployment happens after it (or immediately if the agent reports `deployed=true`). `verify_after` is `workspace.observation_minutes` (default 30) after the start, or three times the average gap between occurrences if that is longer, up to 7 days. The `verify_issue` job (`src/lib/verify.ts`) then decides:

| Result | When |
|---|---|
| `passed` → `resolved/verified` | The source of the error confirms that it did not come back, and no enabled check is failing |
| `failed` → `reopened` | The error came back: an event, a Sentry `regressed` or `escalating` issue webhook, or Sentry's own *last seen* time after the start |
| `inconclusive`, status unchanged | Nobody can confirm it. The note says what is missing |

"Confirms" depends on the source. **Sentry:** with an auth token, Uptime asks when the issue was last seen. Without one, only issues that arrived through the `error` webhook count, because only those report repeats. **HTTP check:** the same check passed again after the recovery that started the window. If a check is failing, Sentry does not answer or the check has not run yet, the job looks again later, for at most a day, then ends as `inconclusive`. The next production deploy, or *Mark deployed*, starts verification again.

Ignoring, un-ignoring, reopening and manual resolving clear `verification` and its note.

## 7. AI analysis history

Every diagnosis is a new row (never updated in place) with model, provider kind, prompt version, evidence JSON, token usage, cost estimate, trigger (`auto_new`, `auto_regression`, `user`, `mcp`) and status (`ok`, `failed`, `skipped`). The UI shows the latest; history is listed under it.

## 8. Audit logs

Written for: workspace create and update, member add or role change, integration connect/disconnect, AI provider add/remove/default, API token create/revoke, GitHub issue creation, manual resolve/ignore, MCP `create_investigation`/`report_fix_result`, demo data load/clear. Never contains secrets or payload bodies.

## 9. Deletion

Deleting a project cascades to its integrations, checks, events, issues, deployments, diagnoses. Deleting a workspace cascades everything. Users can delete demo data in one action (`is_demo = true`).
