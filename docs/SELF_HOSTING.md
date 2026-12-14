# Self-hosting

Uptime is one Next.js application plus a background worker, backed by Postgres. Everything runs on your machine. There is no Uptime account, license key or hosted service to connect to.

- [Install](#install) · [Put it on the internet](#https) · [Accounts and passwords](#accounts)
- [Back up](#backup) · [Upgrade](#upgrade) · [Uninstall](#uninstall)
- [Connect GitHub button](#connect-github-button) · [Local models with Ollama](#local-models) · [Without Docker](#without-docker) · [Settings](#settings) · [Problems](#problems)

## Requirements

- Docker with Compose v2.20 or later, **or** Node.js 22 or later and Postgres 15 or later.
- Internet access for the first build. It downloads packages and fonts.
- A public HTTPS address if Sentry and Vercel should deliver webhooks. HTTP checks, GitHub, AI and MCP on the same machine work without one.

Uptime itself costs nothing. What you may pay for is the server it runs on, a domain name, and an AI provider if you choose a cloud model.

<a id="install"></a>

## Install with Docker Compose

```bash
git clone https://github.com/ishm6m/uptime.git
cd uptime
sh scripts/setup.sh                # or: sh scripts/setup.sh https://uptime.example.com
docker compose up -d --build
```

`setup.sh` writes `.env` with a random encryption key and database password. It never replaces an existing `.env`. **Copy `UPTIME_ENCRYPTION_KEY` to a password manager now:** without it, stored credentials cannot be read.

Open http://localhost:3000 and create the first account. Sign-up then closes.

Compose starts four services:

| Service | What it does |
| --- | --- |
| `db` | Postgres 16. Data is in the Docker volume `uptime_pgdata` (the prefix is the folder name). Not reachable from outside Docker |
| `migrate` | Creates or updates the tables, then exits. It runs on every start and only applies what is missing |
| `web` | The app and API, on port 3000 of this machine only |
| `worker` | Background jobs: diagnoses, HTTP checks, fix verification, Vercel sync, deleting old events |

Check it:

```bash
docker compose ps                              # db, web and worker should be "healthy"
curl http://localhost:3000/api/health          # {"ok":true,"database":"pg"}
```

<a id="https"></a>

## Put it on the internet

The web port is published on `127.0.0.1` only. Put a reverse proxy with HTTPS in front of it. With [Caddy](https://caddyserver.com), which gets a free certificate by itself, this is the whole configuration:

```
uptime.example.com {
	reverse_proxy 127.0.0.1:3000
}
```

Then check two settings in `.env` (`setup.sh` sets both when you give it an https address) and run `docker compose up -d`:

```bash
UPTIME_PUBLIC_URL=https://uptime.example.com
UPTIME_TRUSTED_PROXY_HOPS=1
```

`UPTIME_TRUSTED_PROXY_HOPS` is the number of proxies between visitors and Uptime. Sign-in attempts are limited per IP address. With `0` behind a proxy, all visitors share one limit. With a number that is too high, visitors can fake their address. A CDN in front of your proxy counts as one more.

To open Uptime from other devices on a trusted private network without a proxy, set `UPTIME_BIND=0.0.0.0`. Traffic is then unencrypted.

<a id="accounts"></a>

## Accounts and passwords

There is no email service, so you manage accounts from the server:

```bash
docker compose run --rm worker node worker.mjs set-password person@example.com
```

This prints a new random password. If the account does not exist it is created; if it does, its password is replaced and all its sessions end. Afterwards add the person to a workspace under **Settings**. The same command is how you recover your own account.

To let anyone who can reach the server sign up, set `UPTIME_ALLOW_SIGNUP=true`. Everyone gets their own separate workspace.

<a id="backup"></a>

## Back up and restore

A complete backup is two things, best kept apart: the database, and `UPTIME_ENCRYPTION_KEY` from `.env`.

```bash
docker compose exec -T db pg_dump -U uptime -Fc uptime > uptime-$(date +%F).dump
```

The dump contains production error data and password hashes, so store it like one. Put the command in cron for regular backups.

**Restore.** This replaces everything in the current database. On a new machine, clone the repository and put your old `.env` in it first.

```bash
docker compose stop web worker
docker compose up -d --wait db
docker compose exec -T db psql -U uptime -d uptime -c "DO \$\$ BEGIN CREATE ROLE uptime_app NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END \$\$"
docker compose exec -T db pg_restore -U uptime -d uptime --clean --if-exists --exit-on-error < uptime-2026-01-31.dump
docker compose up -d --build
```

The third command creates the role that the access rules refer to. A dump does not include roles.

<a id="upgrade"></a>

## Upgrade

1. Read [CHANGELOG.md](../CHANGELOG.md) for anything you have to do by hand.
2. Back up, as above. Database changes cannot be undone by going back to older code.
3. Update:

```bash
git pull                       # or: git fetch --tags && git checkout v0.2.0
docker compose up -d --build   # migrate runs before web and worker start
```

To go back, check out the old version and restore the backup. A new major version of Postgres needs a dump and restore, so do not change the `postgres:16` image without one.

<a id="uninstall"></a>

## Uninstall

```bash
docker compose down            # stops Uptime and keeps the data
```

To remove everything, run these. **The first one permanently deletes the database.**

```bash
docker compose down --volumes
docker image rm uptime:local
```

Then delete the folder, including `.env`. At the providers, remove the Sentry internal integration, the Vercel webhook and token, the GitHub App or token, and the MCP server entry in your coding agent.

## Connect GitHub button

Works without setup. The first time someone in a workspace clicks **Connect GitHub**, GitHub asks them to create an app for that workspace, with the right permissions already filled in. Uptime receives the app's credentials, stores them encrypted, and continues to choosing repositories. `UPTIME_PUBLIC_URL` must be the address people open Uptime at, because GitHub sends them back there.

> **New:** this flow is covered by tests against a simulated GitHub, and has not been confirmed against the real one yet. If it fails, please open an issue, and paste a fine-grained token in the project's **Integrations** page instead.

**Optional: one shared app.** If many workspaces use your server, register one app yourself so nobody has to create their own. Workspaces that already created one keep using it.

1. Open the link below with every `https://uptime.example.com` replaced by your `UPTIME_PUBLIC_URL`, and a unique `name`. It prefills GitHub's form (for an organization-owned app use `https://github.com/organizations/<org>/settings/apps/new?...`).

   ```
   https://github.com/settings/apps/new?name=my-uptime&url=https://uptime.example.com&callback_urls[]=https://uptime.example.com/api/github/callback&setup_url=https://uptime.example.com/api/github/callback&setup_on_update=true&public=true&webhook_active=false&metadata=read&contents=read&issues=write
   ```

   For local development use `http://localhost:3000`, and open Uptime at exactly that address.
2. Check the form: **Request user authorization (OAuth) during installation** stays off, **Redirect on update** is on, and the webhook is inactive. Choose "Only on this account" instead of "Any account" if nobody else will connect.
3. Create the app. Copy the **Client ID**, generate a **client secret**, and generate a **private key** (GitHub downloads a `.pem` file).
4. Set the variables and restart web and worker:

   ```bash
   GITHUB_APP_CLIENT_ID=<Client ID>
   GITHUB_APP_CLIENT_SECRET=<client secret>
   GITHUB_APP_SLUG=<the name in github.com/apps/<slug>>
   GITHUB_APP_PRIVATE_KEY=<output of: base64 < app.private-key.pem | tr -d '\n'>
   ```

The private key can create tokens for every repository people connect. Keep it as safe as `UPTIME_ENCRYPTION_KEY`.

<a id="local-models"></a>

## Local models with Ollama

Run Ollama on the same machine, pull a model, and add it in **AI models** with the address `http://host.docker.internal:11434`. Without Docker use `http://localhost:11434`.

```bash
ollama pull qwen2.5-coder:7b
```

On Linux, Ollama listens on `127.0.0.1` only, which containers cannot reach. Set `OLLAMA_HOST` for the Ollama service to the address of the Docker bridge (often `172.17.0.1`), and keep port 11434 closed to the internet, because Ollama has no sign-in.

Uptime refuses AI addresses on private networks, so that nobody with an admin role can use it to reach other services. Ports 11434 (Ollama) and 1234 (LM Studio) on the same machine are allowed. For a model on another machine or port, list every address you use:

```bash
UPTIME_PRIVATE_PROVIDER_HOSTS=host.docker.internal:11434,192.168.1.20:8000
```

Small models may produce weak or invalid answers. Uptime checks every answer, retries once, and shows a failure rather than guessing.

To set one default model for all workspaces, use the `UPTIME_AI_*` variables in `.env.example`.

## Without Docker

```bash
npm ci
npm run build                 # Next.js standalone build + bundled worker (dist/worker.mjs)
export DATABASE_URL=postgres://uptime:secret@localhost:5432/uptime
export UPTIME_ENCRYPTION_KEY=...    # openssl rand -base64 32, once. Keep it and use the same one every time
export UPTIME_PUBLIC_URL=https://uptime.example.com
export UPTIME_TRUSTED_PROXY_HOPS=1  # 0 without a reverse proxy
npm run migrate
npm run start                 # web, in one terminal or service
npm run worker                # worker, in another
```

The database user needs permission to `CREATE ROLE` the first time migrations run (they create the restricted `uptime_app` role used for row-level security). On managed Postgres where that is not allowed, create the role once as an administrator:

```sql
CREATE ROLE uptime_app NOLOGIN;
GRANT uptime_app TO <your app user>;
```

With no `DATABASE_URL`, `npm run dev` uses an embedded PGlite database in `.data/pglite` and runs the worker inside the web process. This is for trying Uptime and for development, not for production.

## Settings

All variables are documented in [.env.example](../.env.example). The important ones:

| Variable | Default | Purpose |
| --- | --- | --- |
| `UPTIME_PUBLIC_URL` | `http://localhost:3000` | Webhook URLs, MCP links. `https` turns on secure cookies and HSTS |
| `UPTIME_ENCRYPTION_KEY` | none, required in production | Encrypts stored credentials |
| `POSTGRES_PASSWORD` | none, required by Compose | Password of the bundled database |
| `DATABASE_URL` | set by Compose | Your own Postgres |
| `UPTIME_ALLOW_SIGNUP` | `false` | `true` keeps sign-up open after the first account |
| `UPTIME_TRUSTED_PROXY_HOPS` | `0` | Number of reverse proxies in front |
| `UPTIME_BIND`, `UPTIME_PORT` | `127.0.0.1`, `3000` | Where Compose publishes the web port |
| `UPTIME_ALLOW_PRIVATE_CHECKS` | `false` | Allow HTTP checks to private addresses |
| `UPTIME_PRIVATE_PROVIDER_HOSTS` | local Ollama and LM Studio | Private addresses allowed for AI and self-hosted Sentry |
| `UPTIME_EVENT_RETENTION_DAYS` | `30` | Raw events older than this are deleted daily |
| `UPTIME_AI_MAX_TOKENS` | `16000`, or `4000` for local and compatible servers | Output limit per model call, including the model's thinking |
| `GITHUB_APP_*` | empty | One shared GitHub App for all workspaces |

Changing `UPTIME_ENCRYPTION_KEY` makes stored credentials unreadable; connect the integrations and AI providers again afterwards. Changing `POSTGRES_PASSWORD` after the first start does not change the password inside the database.

## Problems

| What you see | What to do |
| --- | --- |
| `Run "sh scripts/setup.sh" first` | `.env` is missing or incomplete |
| `web` or `worker` does not start | `docker compose logs migrate db` shows why the database is not ready |
| `password authentication failed` | `POSTGRES_PASSWORD` differs from the one used at the first start. Put the old one back |
| Nothing is diagnosed or checked | `docker compose ps worker` and `docker compose logs worker` |
| Webhooks do not arrive | The address in `UPTIME_PUBLIC_URL` must be reachable from the internet |
| Port 3000 is in use | Set `UPTIME_PORT` in `.env` |
