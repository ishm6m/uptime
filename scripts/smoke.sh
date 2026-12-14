#!/bin/sh
# CI only: checks a running Compose install, then backs it up, DELETES its data, and restores it.
set -eu
[ "${CI:-}" = true ] || { echo "This deletes the database of the running install. It is meant for CI." >&2; exit 1; }
health() { curl -fsS --retry 10 --retry-connrefused --retry-delay 2 http://localhost:3000/api/health; echo; }
sql() { docker compose exec -T db psql -U uptime -d uptime -Atc "$1"; }

health
curl -fsS http://localhost:3000/signup | grep -q "Create the first account"
docker compose run --rm -T worker node worker.mjs set-password smoke@example.com | grep -q "Account created"
curl -fsSL http://localhost:3000/ | grep -q "Sign in"
docker compose port web 3000 | grep -q '^127.0.0.1:'

# the same steps as docs/SELF_HOSTING.md
docker compose exec -T db pg_dump -U uptime -Fc uptime > smoke.dump
docker compose down --volumes
docker compose up -d --wait db
sql "DO \$\$ BEGIN CREATE ROLE uptime_app NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END \$\$"
docker compose exec -T db pg_restore -U uptime -d uptime --clean --if-exists --exit-on-error < smoke.dump
docker compose up -d --wait web worker
health
[ "$(sql "SELECT email FROM users")" = smoke@example.com ]
echo "Install, backup and restore work."
