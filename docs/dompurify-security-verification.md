# DOMPurify dependency security verification

## Remediation

- [GHSA-hrxw-jjj6-2g2j](https://github.com/advisories/GHSA-hrxw-jjj6-2g2j):
  versions before 3.5.0 are affected.
- [GHSA-qm7q-q8h9-jg8q](https://github.com/advisories/GHSA-qm7q-q8h9-jg8q):
  versions before 3.4.18 are affected.
- Both npm and pnpm now override DOMPurify to **3.5.1**. Both lockfiles
  resolve that release with matching registry integrity hashes. jsPDF remains
  on its existing version; no application behavior or unrelated dependencies
  were changed.

## Filesystem inventory and auto-fix scope

Before editing, a recursive filesystem walk discovered dependency manifests,
including hidden and untracked directories. Traversal pruned dependency,
VCS and build-output directories (`node_modules`, `.git`, `vendor`, `.venv`,
`venv`, `target`, `dist`, `build`, `.next`, `.cache`).

| Directory | Package management | Action |
| --- | --- | --- |
| Project root | npm lock and pnpm lock/workspace settings | Ran `npm audit fix --ignore-scripts --omit-lockfile-registry-resolved` and `pnpm audit --fix`; replaced the old exact override and regenerated both locks. Discarded unrelated auto-fix changes. |
| `packages/shared` | npm | Ran npm audit fix; no findings. |
| `packages/deepmerge-safe` | npm | Ran npm audit fix; no findings. |
| `packages/minimatch-legacy` | npm | Ran npm audit fix; no findings. |
| `.agents/skills/brainstorming/scripts` | npm | Ran npm audit fix; no findings. |
| `.local/custom_skills/brainstorming/scripts` | npm, ignored installed tooling | Attempted npm audit fix; existing remote tarball URLs were rejected. No DOMPurify dependency or affected pin exists here. No firewall bypass was used. |
| `.local/skills/replit-auth/templates/lib/replit-auth-web` | Uninstantiated pnpm template | Contains `workspace:*` / `catalog:` placeholders, not a standalone installable project; no DOMPurify reference. |
| `.local/skills/winui-apps/templates/app` | Uninstantiated .NET template | Not an application project; no DOMPurify dependency. |
| `.config/.vscode-server/**` | Installed editor/extension bundles; generally no dependency lock | Inspected manifests and locks for the target dependency. No affected reference found. Did not reinstall or edit managed editor software. |

Only the root dependency graph referenced DOMPurify. Final targeted tests
checked 61 manifest/configuration/lock files discovered through the filesystem,
including ignored tooling and editor metadata.

## Verification results

- `npm ci --ignore-scripts`: passed; installed the locked patched dependency
  without bypassing the configured registry or firewall.
- `npm ls --all`: passed, with no invalid dependency tree.
- `pnpm install --lockfile-only --offline --frozen-lockfile --ignore-scripts`:
  passed.
- `node --test --test-name-pattern='DOMPurify' scripts/test-security-dependencies.cjs`:
  passed. Real Chromium reparsed both advisory attack variants three times;
  no template expression reassembled. Safe HTML remained intact, active
  scripts/handlers were removed, and jsPDF generated a valid PDF header.
- `npm run build`: passed.
- `node scripts/check-general-modals.cjs`: passed all 250 browser checks,
  using synthetic API fixtures at phone, tablet and desktop widths.
- Application workflow restarted successfully; the login page rendered.
- Fresh Replit dependency audit: zero findings.
- npm's broader audit no longer reports DOMPurify or either target advisory.
  It still reports 23 moderate findings unrelated to this remediation.

### Unrelated check failures retained without widening the change

- The full `scripts/test-security-dependencies.cjs` suite encounters an existing
  `ws@8.21.3` pin in the ignored `.local/custom_skills` lock. Executing the
  unchanged test from the base commit reproduces the same failure. Targeted
  DOMPurify checks pass across that directory too.
- `node scripts/check-initial-load-budget.cjs` reports CSS gzip of 8,405 bytes
  against the existing 8,400-byte limit. JavaScript and total gzip limits pass.
  No client source, stylesheet, build configuration or budget was changed.
