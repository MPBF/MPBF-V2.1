#!/usr/bin/env bash
# The entire test run uses a disposable local cluster, never application data.
set -euo pipefail
PG_BIN="$(dirname "$(command -v initdb)")"
PG_TMP="$(mktemp -d /tmp/notifications-test-XXXXXX)"
cleanup() {
  "$PG_BIN/pg_ctl" -D "$PG_TMP/data" -m immediate -w stop >/dev/null 2>&1 || true
  rm -rf "$PG_TMP"
}
trap cleanup EXIT
"$PG_BIN/initdb" -D "$PG_TMP/data" -U runner -A trust --no-locale >"$PG_TMP/init.log"
"$PG_BIN/pg_ctl" -D "$PG_TMP/data" -l "$PG_TMP/server.log" -o "-p 5432 -h '' -k $PG_TMP" -w start
if [ "$#" -eq 0 ]; then
  set -- \
  tests/notifications-api.integration.test.ts tests/attendance-notifications.integration.test.ts tests/whatsapp-archive.integration.test.ts \
  tests/notification-variables.integration.test.ts \
  tests/attendance-authority.integration.test.ts \
  tests/whatsapp-media.integration.test.ts tests/whatsapp-media-provider.test.ts
fi
env -u META_ACCESS_TOKEN -u META_APP_SECRET -u META_VERIFY_TOKEN -u WHATSAPP_SYNC_SECRET \
  NOTIFICATIONS_TEST_SOCKET="$PG_TMP" npx jest --roots tests --runInBand --runTestsByPath "$@"
