#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

# Keep dependency installs repeatable without reinstalling on every merge.
# npm ci removes node_modules, so store the stamp inside that directory.
# Check both dependency inputs: a manifest-only edit must not skip npm ci.
lock_stamp="node_modules/.post-merge-dependencies.sha256"
if [ ! -x node_modules/.bin/tsx ] ||
   [ ! -x node_modules/.bin/vite ] ||
   [ ! -f "$lock_stamp" ] ||
   ! sha256sum -c "$lock_stamp" --status; then
  npm ci --no-audit --no-fund
  sha256sum package.json package-lock.json > "$lock_stamp"
fi

npm run check:replit-userenv
npm run check
npm run build

# Apply only these reviewed, additive development migrations. Never run a broad
# schema push or production migration here.
npx tsx scripts/apply-payroll-approval-migration.ts
npx tsx scripts/apply-daily-attendance-migration.ts