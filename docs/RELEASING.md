# Releasing

For maintainers. Uptime uses [semantic versioning](https://semver.org). Before 1.0, a minor version (0.2.0) may need manual steps when upgrading and a patch version (0.1.1) does not.

## Make a release

1. Check that CI passes on `main`. It includes a clean Docker Compose install with a backup and restore.
2. In `CHANGELOG.md`, rename **Unreleased** to the version and date. Write down anything people must do by hand.
3. `npm version 0.2.0 --no-git-tag-version`, then commit both files as `Release 0.2.0`.
4. Tag and publish:

```bash
git tag -a v0.2.0 -m "Uptime 0.2.0"
git push origin main v0.2.0
gh release create v0.2.0 --title "Uptime 0.2.0" --notes "See CHANGELOG.md"
```

There is no image to publish. People build it from the source they checked out.

## Migrations

Never change a file in `migrations/` after it was released. Add a new numbered file. It has to work on Postgres 15 and PGlite, and tables with workspace data need a row-level security policy.

## The website

`npm run site` writes plain files to `website/out`. Any static host can serve them. The public one runs on Cloudflare Pages, connected to this repository:

| Setting | Value |
| --- | --- |
| Framework preset | None |
| Build command | `npm run site` |
| Build output directory | `website/out` |
| Root directory | empty (the repository root) |

Node.js comes from `.nvmrc`, and response headers from `website/public/_headers`. No environment variables or secrets are needed. On the Free plan (checked December 2026) this means 500 builds a month and 20,000 files per site.
