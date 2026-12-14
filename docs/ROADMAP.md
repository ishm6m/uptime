# Roadmap

Uptime has no release dates. This is what is known to be missing, roughly in the order it would help most. Open an issue before starting on one, so the approach can be agreed first.

**Accounts**
- Change your own password and remove members in the app. Today an operator resets passwords with `set-password`.
- Rotate `UPTIME_ENCRYPTION_KEY` without reconnecting integrations.

**Signals and notifications**
- Outgoing notifications through a webhook you provide, such as Slack or Discord.
- More signal sources: Supabase, Railway, Cloudflare and Postgres health.
- Search and filters for issues.

**AI and agents**
- A different model for each purpose, for example a small one for triage.
- OAuth for MCP clients, next to the current tokens.

**Not planned:** a hosted version, agents that change or deploy code, log storage, tracing.
