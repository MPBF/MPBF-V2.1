#!/usr/bin/env bash
# All writes are confined to a fresh disposable PostgreSQL database.
set -euo pipefail
cd "$(dirname "$0")/.."
temp="$(mktemp -d /tmp/payroll-check.XXXXXX)"
cleanup() {
  pg_ctl -D "$temp/data" -m immediate stop >/dev/null 2>&1 || true
  rm -rf "$temp"
}
trap cleanup EXIT
initdb -D "$temp/data" -A trust --no-locale >"$temp/init.log"
pg_ctl -D "$temp/data" -l "$temp/postgres.log" -o "-h 127.0.0.1 -p 55439 -k $temp" -w start >/dev/null
createdb -U "$(id -un)" -h 127.0.0.1 -p 55439 payroll_test
export PAYROLL_TEST_DATABASE_URL="postgresql://$(id -un)@127.0.0.1:55439/payroll_test"
npx jest --runInBand --roots server/tests --runTestsByPath server/tests/payroll.test.ts server/tests/payroll-excel.test.ts server/tests/payroll-saudi.test.ts \
  --transformIgnorePatterns='/node_modules/(?!(exceljs|archiver-utils|archiver|zip-stream|compress-commons|uuid)/)'
