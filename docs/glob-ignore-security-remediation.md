# Glob ignore-pattern security fix

## Advisory and approach

GHSA-c6wh-w8c3-cv3g affects glob through 14.0.5; the first patched
release is 14.0.6. The application uses 14.0.7 for modern consumers.
Upstream has no patched glob 7 release.

ExcelJS's current release still brings in legacy archive utilities. Their
synchronous glob API is preserved through a small reviewed adapter, which also
supports older error-first callback consumers. All matching, traversal and
ignore handling delegate to upstream 14.0.7; no glob 7 implementation remains.
The adapter intentionally does not emulate the old event-emitter interface.

## Later update: glob 15

Later traversal advisories (including GHSA-w4g8-mp59-hhc3, first patched in
15.0.14) moved modern consumers and the adapter from 14.0.7 to 15.0.20. The
adapter's contract is unchanged. The sections below record the original fix.

## Manifest inventory and automatic fixes

Before editing, a real filesystem walk from the workspace root enumerated
dependency manifests and locks, pruning dependency/VCS/build directories
(`node_modules`, `.git`, `vendor`, `.venv`, `venv`, `target`, `dist`, `build`,
`.next`, `.cache`, `.npm`, `.pnpm-store`) before descending into them.
This included untracked and ignored files, not just Git's tracked files.

Npm automatic fixes were run separately for every discovered npm lock pair:

- Root application (`package.json` / `package-lock.json`).
- `packages/deepmerge-safe`, `packages/minimatch-legacy`, `packages/shared`.
- `.agents/skills/brainstorming/scripts`.
- `.local/custom_skills/brainstorming/scripts`.
- The installed GitHub Actions editor extension's `script/workspace` fixture.
- The new `packages/glob-legacy` package after its creation.

The root also has pnpm configuration and a pnpm lock. It was regenerated from
the npm dependency graph with `pnpm import`, then `pnpm audit --fix` was run.
The npm auto-fix refreshed compatible tool dependencies but left the old
archive glob unresolved; the adapter closes that remaining finding.

The filesystem walk also found 45 editor/template package manifests without
locks. Non-mutating, offline automatic-fix attempts reported `ENOLOCK` for
these. They are installed platform bundles or templates, not independently
installable application projects. Their manifests were still checked for the
reported exact version; none pins `glob@7.2.3`. A supplied C# project template
has no npm glob dependency. Platform bundles were not rewritten or reinstalled.
Other findings in ignored tooling are outside this glob fix.

## Verification

- The filesystem regression checks all 63 discovered npm manifest/config/lock
  files, including ignored editor/tooling files: no `glob@7.2.3` remains pinned.
- `npm ci --no-fund --no-audit`: clean install succeeded.
- `npm ls glob --all`: legacy callers resolve the adapter and all actual glob
  implementations resolve 14.0.7.
- `npm audit`, `pnpm audit`, and the workspace dependency scanner: no findings
  in the application dependency graph.
- `pnpm install --lockfile-only --frozen-lockfile --ignore-scripts`: passed.
- `node --test scripts/test-security-dependencies.cjs`: 10 passed, including
  literal brace-root absolute ignores, sync/callback/Promise traversal,
  packaged-source equality, archive consumers and Arabic Excel round trips.
- Payroll Excel suite: 12 passed.
- `bash scripts/test-attendance-workbook.sh`: 16 passed using its disposable
  local database. Direct invocation correctly refused to run without that
  disposable database; the application database was not used.
- `npm run build`: passed.
- The application workflow restarted successfully; the login screen rendered.
  No signed-in UI changes were made.
