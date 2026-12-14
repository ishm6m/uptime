# Changelog

Changes that matter to people who run Uptime. Versions follow [semantic versioning](https://semver.org).

## Unreleased

## 0.1.0

First public version.

- Detects problems from Sentry errors, Vercel deployments and HTTP checks, and groups them into issues.
- Explains issues with OpenAI, Anthropic, Gemini, any OpenAI-compatible endpoint or local Ollama models. AI is optional.
- Hands fixes to coding agents as fix packets, over MCP or as GitHub issues.
- Verifies fixes in production before calling them resolved.
- Installs with Docker Compose. Workspaces are isolated in the database, and credentials are encrypted.
