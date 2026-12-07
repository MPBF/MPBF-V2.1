#!/usr/bin/env bash
# Disposable localhost PostgreSQL only; never reads application credentials.
set -euo pipefail
cd "$(dirname "$0")/.."
temp="$(mktemp -d /tmp/daily-attendance.XXXXXX)"
trap 'pg_ctl -D "$temp/data" -m immediate stop >/dev/null 2>&1 || true; rm -rf "$temp"' EXIT
initdb -D "$temp/data" -A trust --no-locale --encoding=UTF8 >"$temp/init.log"
pg_ctl -D "$temp/data" -l "$temp/postgres.log" -o "-h 127.0.0.1 -p 55485 -k $temp" -w start >/dev/null
createdb -U "$(id -un)" -h 127.0.0.1 -p 55485 daily_attendance_test
DAILY_ATTENDANCE_TEST_DATABASE_URL="postgresql://$(id -un)@127.0.0.1:55485/daily_attendance_test" \
  npx jest --runInBand --roots server/tests --runTestsByPath server/tests/daily-attendance.test.ts
