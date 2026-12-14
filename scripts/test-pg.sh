#!/usr/bin/env sh
# Run the test suite through the node-postgres driver (wire protocol) using an in-process PGlite server.
# For a real Postgres: TEST_DATABASE_URL=postgres://... DATABASE_POOL_SIZE=1 npx vitest run --no-file-parallelism
set -e
npx pglite-server -p 55432 -m 1 >/dev/null 2>&1 &
PID=$!
trap 'kill $PID' EXIT
sleep 2
TEST_DATABASE_URL=postgres://postgres@127.0.0.1:55432/postgres DATABASE_POOL_SIZE=1 npx vitest run --no-file-parallelism
