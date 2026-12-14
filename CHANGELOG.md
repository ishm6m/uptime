# Changelog

Changes that matter to people who run Uptime. Versions follow [semantic versioning](https://semver.org).

## Unreleased

After upgrading: if you use Sentry, open the project's Integrations page and add an auth token and the Sentry project. Without the token, most fixes can no longer be marked verified, because Uptime has no proof.

- **Verification needs evidence.** An issue is verified only if the source of the error confirms that it did not come back: Sentry's own *last seen* time, Sentry plans that report every error, or the uptime check passing again. Otherwise the new result is *not enough evidence* and the issue stays open. Earlier versions could mark an issue verified because nothing had arrived.
- Sentry's `regressed` and `escalating` states reopen an issue.
- Works with current OpenAI, Anthropic and Gemini models: request parameters, output limits that leave room for thinking, and clear messages when a reply is cut off or declined. New setting `UPTIME_AI_MAX_TOKENS`.
- Secrets are also removed from fix packet titles, MCP results and GitHub issues, and more kinds are recognised.
- Errors that contain NUL characters are no longer lost.
- If `UPTIME_ENCRYPTION_KEY` changed, the Integrations page opens and asks to connect again instead of failing.
- A slow AI model no longer delays uptime checks. One failed check at the end of the window is checked again instead of failing the verification.
- A Sentry integration can be limited to one Sentry project, and one event can belong to two Uptime projects.
- Promoted Vercel deployments count as production from the moment of promotion. Add `deployment.promoted` to the webhook.
- Uptime checks can expect a redirect status such as 301.
- The first Sentry occurrence is counted once, and an issue's severity rises one step at 100 occurrences, not further.
- Ignoring, reopening or resolving by hand clears the old verification result.
- Opening an issue page no longer calls GitHub.
- The database migrates on start. During the upgrade, the old version may reject webhooks for a few seconds.

## 0.1.0

First public version.

- Detects problems from Sentry errors, Vercel deployments and HTTP checks, and groups them into issues.
- Explains issues with OpenAI, Anthropic, Gemini, any OpenAI-compatible endpoint or local Ollama models. AI is optional.
- Hands fixes to coding agents as fix packets, over MCP or as GitHub issues.
- Verifies fixes in production before calling them resolved.
- Installs with Docker Compose. Workspaces are isolated in the database, and credentials are encrypted.
