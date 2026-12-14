# Integrations

Principle: **the user keeps ownership.** Uptime holds the narrowest credential that works, stores it encrypted, and can be disconnected by deleting one row. Nothing requires transferring an account, installing an agent on the user's servers, or granting write access by default.

## 1. Adapters

Each source has a module in `src/lib/integrations/`. A webhook source provides a signature check (`verifySentry`, `verifyVercel`) and a zod-validated normalizer (`normalizeSentry`, `normalizeVercel`). Where an API token is optional there is also a connection test and a pull function (`fetchLatestSentryEvent`, `syncVercel`). They are wired together in `integrations/index.ts`.

`NormalizedEvent` = `{ source, kind: 'error'|'deployment'|'issue_state', externalId, fingerprint?, title, message, level, environment, occurredAt, culprit?, stack?, url?, deployment?: {...}, raw }`. All sources feed `ingest()` in `src/lib/ingest.ts`.

Webhook URL per integration: `POST {UPTIME_PUBLIC_URL}/api/webhooks/{sentry|vercel}/{integrationId}`. The integration id routes the event to a workspace+project; the per-integration secret authenticates it. An unknown id and a bad signature both return 401, and the signature is computed either way.

## 2. GitHub

**Auth: GitHub App (ADR-012).** Each workspace has its own (`github_apps`), or uses the server's `GITHUB_APP_*` app; its own wins. Permissions: Metadata read, Contents read, Issues read and write; no webhooks.

0. *No app yet:* the browser posts a manifest to `github.com/settings/apps/new`. GitHub returns to the callback with a one-time code, which Uptime trades for the app credentials at `POST /app-manifests/{code}/conversions`, then continues to the install page (step 3).
1. *Connect GitHub* stores state, PKCE verifier, user, workspace and return path in an encrypted 15-minute cookie and redirects to GitHub's authorize page.
2. `GET /api/github/callback` checks cookie, state, user and admin role, exchanges the code, and lists `GET /user/installations` and `GET /user/installations/{id}/repositories` with the user token, which is then discarded.
3. No installation yet: redirect to the app's install page. GitHub returns without a code, and step 1's redirect repeats. `installation_id` in the URL can be forged and is ignored.
4. Picking a repository stores `installation_id` in the integration's `config`. `githubAccess()` creates a one-hour token for that single repository with `POST /app/installations/{id}/access_tokens`.

**Fallback: fine-grained personal access token (ADR-007).** User creates a token scoped to *one repository* with:

| Permission | Level | Why |
|---|---|---|
| Metadata | Read | repository info (mandatory for all fine-grained tokens) |
| Contents | Read | commit metadata for deployment correlation |
| Issues | Read **and write** — *optional* | only if the user wants *Create GitHub issue* |

Calls: `GET /repos/{o}/{r}` (test), `GET /repos/{o}/{r}/commits?per_page=10&sha=`, `POST /repos/{o}/{r}/issues` (only from an explicit button that shows a preview of the title/body first; audit-logged). Headers: `Accept: application/vnd.github+json`, `X-GitHub-Api-Version: 2022-11-28`.

GitHub App webhooks (commit and installation events) are not used yet: if someone uninstalls the app on GitHub, Uptime finds out at the next request.

## 3. Sentry

**Setup:** Sentry → Settings → Developer Settings → *Custom Integration → Internal Integration*. Webhook URL = Uptime URL above. Enable the *issue* webhook, and *error* if your plan has it (Sentry: Business or Enterprise; alert-rule action optional). Permissions: *Issue & Event: Read*. Paste **Client Secret** (webhook verification) and the **auth token** + org slug (optional; used to pull the latest event's stack trace and to ask when an issue was last seen). Set **Sentry project** (slug or numeric ID): the integration sends the issues of every project in the organization, and Uptime ignores the others only if this is set.

**Verification:** `Sentry-Hook-Signature` = hex HMAC-SHA256 of the raw body with the Client Secret; timing-safe compare.

**Resources handled** (`Sentry-Hook-Resource`):

| Resource / action | Effect |
|---|---|
| `issue` / `created` | Upsert issue (fingerprint `sentry:<issue.id>`), enqueue diagnosis; if token present enqueue `fetch_sentry_event` for stack |
| `issue` / `resolved`, `archived`, `assigned`, `unresolved` | Recorded as activity; never marks anything verified. `unresolved` with substatus `regressed` or `escalating`, or a `lastSeen` after the fix went live (or after the issue was resolved), means the error is back → `reopened`. It is not counted as an occurrence. Any other `unresolved` during the window blocks verification |
| `error` / `created` | Occurrence event (the first one is the same as `issue` / `created` and counted once): dedupe on `event_id`, fingerprint `sentry:<issue_id>`, stack from `exception.values[].stacktrace.frames` |
| `event_alert` / `triggered` | Same as error |

**Regression:** an occurrence for an Uptime issue in `resolved` → `reopened` + diagnosis re-run (`trigger=auto_regression`).

## 4. Vercel

**Setup:** Vercel → Team Settings → Webhooks → create webhook for *Deployment Created / Succeeded / Error / Canceled / Promoted*, URL = Uptime URL above. Paste the webhook **secret**. Optionally paste a Vercel **access token** (scoped to the team) + project id to sync deployment history (`GET https://api.vercel.com/v6/deployments?projectId=…&limit=20`).

**Plans:** Vercel offers account webhooks only on [Pro and Enterprise](https://vercel.com/docs/webhooks). On the free (Hobby) plan, leave the webhook secret empty and enter an access token and the project id. Uptime then loads the 20 most recent deployments when you click **Connect**, and again each time you click **Sync deployments**. It does not sync on its own, so click the button after a deploy.

> **Not confirmed yet:** the Vercel integration is covered by tests against simulated webhooks and API replies. It has not been tested successfully with a real Vercel account. If something fails, please open an issue.

**Verification:** `x-vercel-signature` = hex HMAC-SHA1 of the raw body with the secret; timing-safe compare.

**Normalization:** `payload.deployment.id` → deployment external id; `type` → status (`created→building`, `succeeded|ready→ready`, `error→error`, `canceled→canceled`, `promoted→ready`); `payload.deployment.meta.githubCommitSha|githubCommitMessage|githubCommitRef|githubCommitAuthorLogin` → commit fields; `payload.target` → environment (`production` or `preview`). `deployment.promoted` has no target: it makes the deployment a production one, ready at the time of promotion. Event dedupe key: webhook `id`. Deployments that arrive for a project id other than the configured one are ignored (one Vercel webhook can serve a whole team).

**Regression indicator:** issues whose `first_seen` falls within 2 h after a production deployment get `first_deployment_id` set; the deployment row shows *N new issues after this deploy*.

**Verification trigger:** production `ready` deployment after an issue's `fix_reported_at` → `verification=pending`, `verify_after = ready_at + observation window`.

## 5. Uptime (HTTP) checks

Native, no third party. Per check: URL (http/https), interval (60–3600 s, default 300), expected status (default 200), timeout (1–30 s, default 10), optional expected substring (first 256 KB of body). `GET` with `User-Agent: UptimeMonitor/1.0 (+{UPTIME_PUBLIC_URL})`, redirects followed (max 5), unless the expected status is itself a redirect (3xx).

- **SSRF guard:** hostname resolved; loopback/private/link-local/metadata ranges rejected unless `UPTIME_ALLOW_PRIVATE_CHECKS=true`.
- **Issues from checks:** 2 consecutive failures → issue fingerprint `check:<id>` (`severity` high), auto-recovery recorded as an event; the issue is verified-resolved by the normal verification rules (the check passed again after it recovered).
- Cost guard: min interval 60 s, no retries within an interval.

## 6. MCP

See [system architecture](SYSTEM_ARCHITECTURE.md), section 8. Tools:

| Tool | Input | Output | Side effect |
|---|---|---|---|
| `list_projects` | — | projects + health | — |
| `get_project_health` | project_id | health, open issue counts, latest deploy, checks | — |
| `list_open_issues` | project_id?, limit≤50 | issues sorted by severity, last_seen | — |
| `get_issue_details` | issue_id | issue, recent events, stack, latest diagnosis | — |
| `get_deployment_history` | project_id, limit≤50 | deployments with linked issue counts | — |
| `get_fix_packet` | issue_id | markdown + structured packet | — |
| `create_investigation` | issue_id, question?, notes? | investigation id | status → investigating; audit |
| `report_fix_result` | issue_id, summary, commit_sha?, pr_url?, deployed? | new status + verification plan | status → fix_in_progress; audit |

Claude Code: `claude mcp add --transport http uptime https://<host>/api/mcp --header "Authorization: Bearer upt_…"`. Codex (`~/.codex/config.toml`): `[mcp_servers.uptime] url = "https://<host>/api/mcp"`, `bearer_token_env_var = "UPTIME_TOKEN"`.

## 7. OAuth flows

GitHub uses the GitHub App web flow described in §2. Everything else uses **no OAuth**: tokens and secrets are pasted by the user, which works on every server without registering an OAuth app for each one (ADR-007).

## 8. Webhook verification summary

| Source | Header | Algorithm | Secret |
|---|---|---|---|
| Sentry | `Sentry-Hook-Signature` | HMAC-SHA256 hex over raw body | Internal integration Client Secret |
| Vercel | `x-vercel-signature` | HMAC-SHA1 hex over raw body | Webhook secret |

The raw body is read before parsing and reading stops at 1 MB; comparisons via `crypto.timingSafeEqual` on equal-length buffers.

## 9. Rate limiting

- Inbound: per-integration webhook limit 600/min, sign-in limits per IP address and per email, MCP 120/min per token — fixed-window counters in Postgres (`rate_limits` table; no Redis).
- Outbound: GitHub/Vercel/Sentry calls made by background jobs respect `Retry-After`: the job runs again at that time.

## 10. Failure recovery

- Webhooks: provider retries + our idempotent dedupe ⇒ at-least-once safe.
- Pull syncs are idempotent upserts keyed by external id, so a missed webhook is healed by the next sync (*Sync deployments* button on Vercel integration).
- Credential failures set `integrations.status='error'` + `last_error`; UI shows *Reconnect*. Webhooks keep being accepted (secret is separate from API token).
