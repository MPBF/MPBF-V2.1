#!/usr/bin/env bash
# One process owns the disposable database for the entire browser run.
# No application database URLs, app server, provider or background workers are used.
set -euo pipefail
PG_BIN="${PG_BIN:-$(dirname "$(command -v initdb)")}"
PG_TMP="$(mktemp -d /tmp/notifications-test-XXXXXX)"
cleanup() {
  "$PG_BIN/pg_ctl" -D "$PG_TMP/data" -m immediate -w stop >/dev/null 2>&1 || true
  rm -rf "$PG_TMP"
}
trap cleanup EXIT
"$PG_BIN/initdb" -D "$PG_TMP/data" -U runner -A trust --no-locale >"$PG_TMP/init.log"
"$PG_BIN/pg_ctl" -D "$PG_TMP/data" -l "$PG_TMP/server.log" -o "-h '' -k $PG_TMP" -w start
NOTIFICATIONS_TEST_SOCKET="$PG_TMP" node node_modules/jest/bin/jest.js --runInBand \
  --runTestsByPath tests/attendance-readiness.browser.test.ts \
  --config '{"testEnvironment":"node","roots":["<rootDir>/tests"],"moduleNameMapper":{"^@shared/(.*)$":"<rootDir>/shared/$1"},"transform":{"^.+\\.tsx?$":["ts-jest",{"isolatedModules":true,"tsconfig":false,"diagnostics":false}]},"testTimeout":20000}'
