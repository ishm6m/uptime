#!/bin/sh
# CI only: installs the previous version with Docker Compose, fills it with data, upgrades it as docs/SELF_HOSTING.md
# describes, and checks that the data still works. Usage: sh scripts/upgrade.sh <commit or tag of the previous version>
set -eu
[ "${CI:-}" = true ] || { echo "This replaces the running install. It is meant for CI." >&2; exit 1; }
old=$(mktemp -d)/uptime
git worktree add --detach "$old" "$1"
export COMPOSE_PROJECT_NAME=uptime # both versions use the same volume

sql() { docker compose exec -T db psql -U uptime -d uptime -v ON_ERROR_STOP=1 -qAtc "$1"; }
equal() { [ "$2" = "$3" ] || { echo "FAILED: $1: expected '$3', got '$2'" >&2; exit 1; }; echo "ok: $1"; }
secret=upgrade-test-client-secret
# a signed Sentry "error" webhook; prints the HTTP status
webhook() { # integration, event id, Sentry issue id
  body="{\"action\":\"created\",\"data\":{\"error\":{\"event_id\":\"$2\",\"issue_id\":\"$3\",\"title\":\"UpgradeError: $3\"}}}"
  sig=$(printf %s "$body" | openssl dgst -sha256 -hmac "$secret" | sed 's/.* //')
  curl -sS -o /dev/null -w '%{http_code}' -H "sentry-hook-resource: error" -H "sentry-hook-signature: $sig" -d "$body" "http://localhost:3000/api/webhooks/sentry/$1"
}
issue() { sql "SELECT $2 FROM issues WHERE project_id='$p1' AND fingerprint='sentry:$1'"; }
counts() { sql "SELECT (SELECT count(*) FROM users), (SELECT count(*) FROM sessions), (SELECT count(*) FROM projects), (SELECT count(*) FROM integrations), (SELECT count(*) FROM issues), (SELECT count(*) FROM events), (SELECT count(*) FROM fix_reports), (SELECT count(*) FROM checks)"; }

echo "== previous version"
(cd "$old" && sh scripts/setup.sh && docker compose up -d --build --wait web worker)
cp "$old/.env" .env
equal "the previous version does not have the new migration" "$(sql "SELECT count(*) FROM schema_migrations WHERE name LIKE '004%'")" 0
old_image=$(docker compose ps -q web | xargs docker inspect -f '{{.Image}}')

docker compose exec -T worker node worker.mjs set-password upgrade@example.com > /dev/null
user=$(sql "SELECT id FROM users")
token=$(openssl rand -hex 32)
sql "INSERT INTO sessions(id, user_id, expires_at) VALUES (encode(sha256('$token'), 'hex'), '$user', now() + interval '1 day')"
ws=$(sql "INSERT INTO workspaces(name) VALUES ('Upgrade') RETURNING id")
sql "INSERT INTO workspace_members VALUES ('$ws', '$user', 'owner')"
p1=$(sql "INSERT INTO projects(workspace_id, name) VALUES ('$ws', 'One') RETURNING id")
p2=$(sql "INSERT INTO projects(workspace_id, name) VALUES ('$ws', 'Two') RETURNING id")
# the same format as encrypt() in src/lib/crypto.ts, with the key of this install
enc=$(docker compose exec -T web node -e '
  const iv = crypto.randomBytes(12), c = crypto.createCipheriv("aes-256-gcm", Buffer.from(process.env.UPTIME_ENCRYPTION_KEY, "base64"), iv);
  const ct = Buffer.concat([c.update(process.argv[1]), c.final()]);
  console.log(["v1", ...[iv, c.getAuthTag(), ct].map((b) => b.toString("base64"))].join(":"));' "$secret")
i1=$(sql "INSERT INTO integrations(workspace_id, project_id, kind, webhook_secret_enc) VALUES ('$ws', '$p1', 'sentry', '$enc') RETURNING id")
i2=$(sql "INSERT INTO integrations(workspace_id, project_id, kind, webhook_secret_enc) VALUES ('$ws', '$p2', 'sentry', '$enc') RETURNING id")
equal "the previous version accepts a webhook" "$(webhook "$i1" e1 waiting)" 202
equal "the previous version accepts a second webhook" "$(webhook "$i1" e2 fixed)" 202
sql "INSERT INTO checks(workspace_id, project_id, url, next_run_at) VALUES ('$ws', '$p1', 'https://example.com/', now() + interval '1 day')"
# one fix is being verified during the upgrade, one was verified before it
waiting=$(issue waiting id)
sql "INSERT INTO fix_reports(workspace_id, issue_id, summary, reported_by) VALUES ('$ws', '$waiting', 'A fix', 'test')"
sql "UPDATE issues SET status='fix_in_progress', verification='pending', fix_reported_at=now(), verify_started_at=now() + interval '1 second', verify_after=now() + interval '1 day' WHERE id='$waiting'"
sql "INSERT INTO jobs(kind, workspace_id, payload, run_at, dedupe_key) VALUES ('verify_issue', '$ws', '{\"issueId\":\"$waiting\"}', now() + interval '1 day', 'verify:$waiting')"
sql "UPDATE issues SET status='resolved', resolution='verified', verification='passed', resolved_at=now(), verification_note='Kept note' WHERE id='$(issue fixed id)'"
before=$(counts)

echo "== upgrade"
docker compose up -d --build --wait web worker
[ "$(docker compose ps -q web | xargs docker inspect -f '{{.Image}}')" != "$old_image" ] || { echo "FAILED: the old image is still running" >&2; exit 1; }
curl -fsS http://localhost:3000/api/health; echo

equal "every migration was applied once" "$(sql "SELECT count(*) FROM schema_migrations")" "$(ls migrations | wc -l | tr -d ' ')"
equal "no rows were lost" "$(counts)" "$before"
equal "an earlier result is kept" "$(issue fixed "status, verification, verification_note")" "resolved|passed|Kept note"
equal "a running verification is kept" "$(issue waiting "status, verification")" "fix_in_progress|pending"
page=$(curl -fsS -H "Cookie: uptime_session=$token" "http://localhost:3000/app/issues/$waiting")
equal "the old session opens an old issue" "$(printf %s "$page" | grep -c "UpgradeError: waiting" | sed 's/^[1-9][0-9]*$/shown/')" shown

# old encrypted credentials, old events and the new per-project rule
equal "a repeated old event is a duplicate" "$(webhook "$i1" e1 waiting)" 200
equal "the same event counts for another project" "$(webhook "$i2" e1 waiting)" 202
equal "a new event is accepted" "$(webhook "$i1" e3 new)" 202
equal "an error reopens an issue from before the upgrade" "$(webhook "$i1" e4 fixed) $(issue fixed "status, occurrences")" "202 reopened|2"

# the new worker finishes the old verification: no Sentry token, so there is no proof
sql "UPDATE issues SET verify_after=now() WHERE id='$waiting'"
sql "UPDATE jobs SET run_at=now() WHERE dedupe_key='verify:$waiting'"
n=0
while [ "$(issue waiting verification)" = pending ] && [ $n -lt 30 ]; do n=$((n + 1)); sleep 2; done
equal "the old verification ends without a false 'verified'" "$(issue waiting "status, verification")" "fix_in_progress|inconclusive"

echo "Upgrade works and the data is kept."
