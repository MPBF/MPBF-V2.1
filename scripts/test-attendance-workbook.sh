#!/usr/bin/env bash
# Never writes to an application database: creates and destroys its own PostgreSQL cluster.
set -euo pipefail
cd "$(dirname "$0")/.."
temp="$(mktemp -d /tmp/attendance-workbook.XXXXXX)"
trap 'pg_ctl -D "$temp/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$temp"' EXIT
initdb -D "$temp/data" -A trust --no-locale >"$temp/init.log"
pg_ctl -D "$temp/data" -l "$temp/postgres.log" -o "-h 127.0.0.1 -p 55438 -k $temp" -w start >/dev/null
createdb -U "$(id -un)" -h 127.0.0.1 -p 55438 attendance_workbook_test
ATTENDANCE_WORKBOOK_TEST_DATABASE_URL="postgresql://$(id -un)@127.0.0.1:55438/attendance_workbook_test" \
  npx jest --runInBand --roots server/tests --runTestsByPath server/tests/attendance-workbook.test.ts
