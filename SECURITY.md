# Security

Uptime holds credentials for other systems (GitHub, Sentry, Vercel, AI providers) and receives production error data. This page describes how it protects them and how to report a vulnerability.

## Reporting a vulnerability

Please do **not** open a public issue. Use GitHub's private vulnerability reporting ("Report a vulnerability" on the repository's Security tab). Include the version or commit, steps to reproduce and the impact you expect. Only the latest release and the `main` branch receive fixes. Uptime is maintained by volunteers, so there is no guaranteed response time.

## What Uptime does

**Credentials**
- Integration tokens, webhook signing secrets and AI provider keys are encrypted with AES-256-GCM using `UPTIME_ENCRYPTION_KEY`. They are decrypted only in server code that needs them and never returned to the browser or to MCP clients. AI keys are shown only as their last 4 characters.
- The GitHub app a workspace creates belongs to that workspace only. Its private key and client secret are encrypted at rest and never sent to the browser.
- GitHub accounts connected with the button store no token. Uptime creates one-hour tokens limited to one repository when needed. It only accepts installations and repositories that GitHub lists for the person connecting; the installation id in the callback URL is ignored.
- Passwords are hashed with scrypt. Session tokens and API tokens are stored as SHA-256 hashes; API tokens are shown once.
- Revealing a webhook signing secret is an admin action and is written to the audit log.

**Isolation**
- Every workspace-scoped table has a Postgres row-level security policy keyed on `app.workspace_id`. Application queries run as the restricted `uptime_app` role inside a transaction that binds the workspace, so a missing `WHERE` clause cannot leak another workspace's data. Tests cover cross-workspace reads and writes.
- Only an owner can grant the owner role or change the role of an owner or admin, and the last owner cannot be demoted.
- Authorization is checked on every server action and API call, not only in the UI. Deep links to another workspace's issue return 404.

**Inbound webhooks**
- Sentry (`Sentry-Hook-Signature`, HMAC-SHA256) and Vercel (`x-vercel-signature`, HMAC-SHA1) signatures are verified over the raw body with a constant-time comparison before any parsing.
- Unknown integration ids and bad signatures return the same 401. Bodies over 1 MB are rejected. Each integration is rate limited. Deliveries are deduplicated by provider event id.

**Outbound requests (SSRF)**
- HTTP checks resolve the target and refuse private, loopback, link-local and metadata addresses, including after each redirect (max 5). At most 256 KB of a response is read. Operators who need intranet checks can set `UPTIME_ALLOW_PRIVATE_CHECKS=true`.
- AI provider and self-hosted Sentry URLs may not be on private addresses, and redirects are not followed. The exceptions are the host and port pairs in `UPTIME_PRIVATE_PROVIDER_HOSTS`, by default only Ollama (11434) and LM Studio (1234) on the same machine. Set it to an empty value to allow none.

**AI**
- AI can be disabled per workspace; then nothing is sent to any model.
- Text that leaves Uptime (model prompts, fix packets, MCP results, GitHub issues) is redacted by pattern: API keys, GitHub/Slack/AWS/Google tokens, JWTs, private keys, bearer credentials, passwords, connection strings, email and IP addresses. Links in MCP results keep their IP address. Patterns cannot recognise every secret, so read a GitHub draft before you create it. Evidence sent to a model is also wrapped as untrusted data. Prompts instruct the model to ignore instructions inside evidence, and output is validated against a schema and checked in code: unknown citations are removed, uncited facts are demoted, confidence is capped when evidence is thin.
- Fix packets tell coding agents to treat production data as untrusted input.

**Actions with side effects**
- Creating a GitHub issue requires an explicit click after previewing the title and body. Uptime never pushes code, merges, deploys or changes provider settings.
- MCP tokens act with member rights: they can read issues and report fixes but cannot change settings, see credentials or manage members.

**Web**
- Session cookies are `HttpOnly`, `SameSite=Lax`, and `Secure` when `UPTIME_PUBLIC_URL` is https. Server actions are protected against CSRF by Next.js's Origin/Host check.
- Every page has a Content-Security-Policy that only runs scripts carrying a per-request nonce, and cannot be framed. With an https `UPTIME_PUBLIC_URL`, HSTS is sent.
- Sign-in is rate limited per IP address and per email, sign-up per IP address. A client-supplied `X-Forwarded-For` is ignored unless `UPTIME_TRUSTED_PROXY_HOPS` says a proxy is in front.
- Sign-up closes after the first account unless `UPTIME_ALLOW_SIGNUP=true`.

## Operator checklist

- Create the first account right after installing: until then, anyone who can reach the server can.
- Generate secrets with `sh scripts/setup.sh`, and keep a copy of `UPTIME_ENCRYPTION_KEY` apart from the database backups.
- Serve Uptime over HTTPS, set `UPTIME_PUBLIC_URL` to the https address, and set `UPTIME_TRUSTED_PROXY_HOPS` to the number of proxies in front.
- Do not expose Postgres or Ollama to the internet.
- Update regularly: watch the repository's releases.
- If you set a shared GitHub App, protect `GITHUB_APP_PRIVATE_KEY` like the encryption key: it can create tokens for every connected repository. If you paste GitHub tokens instead, use fine-grained ones limited to one repository.

## Known limitations

- Private-address checks resolve a name before the request resolves it again. Somebody who controls a domain's DNS and has an admin role could change the answer in between. If you host workspaces for people you do not trust, also block outgoing traffic to your internal network at the firewall.
- There is no two-factor authentication, no password change in the app and no reset by email. The operator resets passwords with `set-password` ([guide](docs/SELF_HOSTING.md#accounts)).
- Members cannot be removed from a workspace in the app yet; they can be demoted to `member`.
- Changing `UPTIME_ENCRYPTION_KEY` means connecting integrations again.
- Rate limits are stored in Postgres. They slow down password guessing and are not protection against floods of traffic.
- The style part of the Content-Security-Policy allows inline styles.
