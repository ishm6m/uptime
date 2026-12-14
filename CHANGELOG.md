# Changelog

Changes that matter to people who run Uptime. Versions follow [semantic versioning](https://semver.org).

## 0.1.0 (2026-12-14)

First public version.

- Detects problems from Sentry errors, Vercel deployments and HTTP checks, and groups them into issues. Uptime checks can expect a redirect status such as 301.
- Explains issues with OpenAI, Anthropic, Gemini, any OpenAI-compatible endpoint or local Ollama models. AI is optional.
- Hands fixes to coding agents as fix packets, over MCP or as GitHub issues. Opening an issue page does not call GitHub.
- Installs with Docker Compose, and the database migrates on start. Workspaces are isolated in the database, and credentials are encrypted.

**Verification**

- Verifies fixes in production before calling them resolved, and needs evidence for it: an issue is verified only if the source of the error confirms that it did not come back. That is Sentry's own *last seen* time, a Sentry plan that reports every error, or the uptime check passing again. Otherwise the result is *not enough evidence* and the issue stays open.
- If you use Sentry, add an auth token and the Sentry project on the project's Integrations page. Without the token, most fixes cannot be marked verified, because Uptime has no proof.
- One failed check at the end of the window is checked again before the verification fails.
- Ignoring, reopening or resolving by hand clears the old verification result.

**Sentry and Vercel**

- Sentry's `regressed` and `escalating` states reopen an issue.
- A Sentry integration can be limited to one Sentry project, and one event can belong to two Uptime projects.
- When the first events of a new issue arrive at the same moment, they become occurrences of the same issue. The first Sentry occurrence is counted once, and an issue's severity rises one step at 100 occurrences, not further.
- Errors that contain NUL characters or broken Unicode are accepted.
- Promoted Vercel deployments count as production from the moment of promotion, if the webhook includes `deployment.promoted`.
- Vercel webhooks need a Vercel Pro or Enterprise plan. On the free plan, sync deployments with an access token instead.

**AI**

- Requests to OpenAI, Anthropic and Gemini follow their current documentation: request parameters, output limits that leave room for thinking, and clear messages when a reply is cut off or declined. `UPTIME_AI_MAX_TOKENS` sets the output limit. The default time limit per call is 180 seconds for every provider. Cost estimates cover current models.
- A slow AI model does not delay uptime checks, and a long AI request is not started a second time while it runs.
- A diagnosis or verification that gives up after repeated errors says so on the issue.

**Secrets**

- Secrets are removed from fix packets, MCP results and GitHub issues. Recognition works by pattern, so it cannot catch every secret.
- If `UPTIME_ENCRYPTION_KEY` changes, project and issue pages still open, and the Integrations page asks to connect again.

**Not confirmed with real accounts yet**

- The GitHub and Vercel integrations are tested against simulated services only. If something fails, please open an issue.
