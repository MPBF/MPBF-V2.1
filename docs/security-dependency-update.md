# Dependency security update — 2026-12-02

> 2026-12-31: minimatch is now 11.0.31 (GHSA-p9q2-3w37-w9wr), with
> brace-expansion 5.1.6 and local adapter 1.0.4. Versions below are historical.
> The regression walk now skips the ignored `.local` cache.

No deployment, database changes, permission changes, or real message sends were
performed.

## Filesystem inventory and per-project remediation

The first operation walked the actual filesystem from the repository root using
`find`, pruning `node_modules`, `.git`, `vendor`, `.venv`, `venv`, `target`,
`dist`, `build`, `.next`, and `.cache` before descending. The search covered
Node/npm/pnpm/Yarn/Bun, Python, Ruby, Go, Rust, Maven, Gradle, Composer and NuGet
manifests and lockfiles, including untracked and ignored files.

Discovered dependency sets:

| Location | Manager/classification | Action |
| --- | --- | --- |
| Root `package.json`, `package-lock.json` | npm application | Ran `npm audit fix`; updated remaining explicit pins and regenerated lock; clean `npm ci`, audit and full tree validation passed |
| Root `pnpm-workspace.yaml`, `pnpm-lock.yaml` | Secondary pnpm graph | Ran `pnpm audit --fix`, replaced overlapping generated ranges with explicit compatible overrides, regenerated lock, then frozen-installed and audited in isolation |
| `packages/shared/package.json`, lock | npm, dependency-free | Independent audit fix succeeded |
| `packages/deepmerge-safe/package.json` | npm, dependency-free | Audit initially returned `ENOLOCK`; generated a lock and reran the fix successfully |
| `packages/minimatch-legacy/package.json` | npm local compatibility package | Audit initially returned `ENOLOCK`; upgraded upstream matcher, generated lock, reran fix, repacked archive and removed superseded archive |
| `.agents/skills/brainstorming/scripts/package.json`, lock | Independent npm helper | Ran its own audit fix, raised WebSocket dependency floor, regenerated lock and clean-installed |
| `.local/custom_skills/brainstorming/scripts/package.json`, lock | Ignored installed helper copy | Audit initially rejected old registry URLs; regenerated portable lock with matching safe helper dependencies, independently fixed, clean-installed and audited; durable helper changes are in `.agents`, not this ignored cache |
| `.local/skills/replit-auth/templates/lib/replit-auth-web/package.json` | Uninstantiated workspace template | Per-directory dry-run fix returned `ENOLOCK`; workspace/catalog placeholders are not installable standalone dependencies and pin none of the reported releases |
| `.local/skills/winui-apps/templates/app/MyApp.csproj` | Uninstantiated .NET template | No listed npm package pins; not an active .NET application |
| `.config/.vscode-server/**/package.json` and extension sample workspace lock | Installed editor/vendor distribution | Enumerated every manifest and attempted non-mutating offline per-directory audit fixes; extension manifests returned `ENOLOCK`, while the sample workspace returned no findings; bundled editor code was not rewritten |

Editor packages are installed distributions, not application source. Updating
their manifests alone would not patch compiled extension code. They remain
excluded from source control and application publish snapshots. The final
regression walk nevertheless checks their metadata, as well as ignored helper
metadata, for the exact reported package/version pairs.

## Patched versions

Versions were checked against the GitHub advisory records:

| Package | Selected version | Advisories |
| --- | --- | --- |
| minimatch | 11.0.10 | GHSA-cf2h-pxjq-68xw, GHSA-c859-jr93-m5j4, GHSA-hqmv-qgp3-jx75 |
| ws | 8.23.1 | GHSA-37g9-w4hg-h9qr |
| glob, modern consumers | 14.0.7 | GHSA-qxr8-q827-836c |
| cross-spawn | 7.1.2 | GHSA-ghv9-86vm-4v8m |
| fast-xml-parser | 5.12.1 | GHSA-7cfw-w2rf-f3jc |

Legacy glob 7 remains on its existing callable API; its matcher is the local
adapter delegating to patched minimatch 11.0.10. Modern glob and minimatch
consumers receive upstream packages directly. Cross-spawn stays on major 7,
avoiding an unrelated major upgrade. Both package-manager graphs carry the same
security policy. The new local archive is checked byte-for-byte against source.

## Verification results

Passed:

- Root `npm ci --no-audit --no-fund`.
- Root `npm audit`: zero vulnerabilities.
- Root `npm ls --all`: no invalid dependency tree entries.
- Secondary graph: isolated `pnpm install --frozen-lockfile --ignore-scripts`,
  matcher smoke test, and `pnpm audit`: zero vulnerabilities.
- Independent helper clean installs and audits: zero vulnerabilities.
- `node --test scripts/test-security-dependencies.cjs`: five passing tests.
  Covers filesystem-wide manifest/lock checks, archive/source parity, real
  legacy synchronous/asynchronous and modern glob traversal, process spawning,
  XML validation/parsing, and WebSocket echo/ping/pong.
- `npm run check`.
- `npm run build`.
- Fresh dependency security scan: zero findings at every severity.
- Managed app restart: listening on port 5000; screenshot confirmed the public
  login page renders. No actual account was used to verify signed-in screens.

Additional checks with a remaining failure:

- `node scripts/check-initial-load-budget.cjs`: initial CSS is **8,405 bytes
  gzip**, exceeding its **8,400-byte** limit by five bytes. Initial JS is
  155,597 bytes gzip. No budget limits or UI styles were changed.
- `node scripts/check-deferred-loading.cjs`: Arabic/English receipt PDF checks
  passed, then the same CSS budget assertion stopped the script before its
  remaining checks.
- An attempt to compare with the original dependency baseline could not
  complete: the package firewall blocks vulnerable `cross-spawn@7.0.6`.
  Therefore this update does **not** claim the CSS overage was pre-existing.
  No firewall bypass was attempted.
