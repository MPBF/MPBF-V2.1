---
name: Dependency security alternatives
description: Why this project uses a bounded braces fork and ExcelJS rather than audit exclusions.
---

Prefer functional removal or mitigation over suppressing dependency findings when upstream metadata or maintenance prevents a normal upgrade.

**Why:** Upstream braces had no depth-guard release, while the maintained vendor SheetJS release still triggered advisories written against the abandoned npm package. Aliasing SheetJS merely to change scanner identity would conceal the issue rather than simplify the dependency graph.

**How to apply:** Keep the exact depth-guarded braces fork until upstream offers an equivalent verified fix; preserve hostile-nesting and normal-pattern tests through real consumers. Attendance exports use the existing ExcelJS dependency, not another SheetJS alias. Installed editor extensions are not application packages; editing their manifest does not patch bundled code.

Local security replacements must preserve behavior, not merely change scanner identity.

**Why:** Deepmerge's prototype-poisoning advisory had no patched upstream release; minimatch's patched major changed the CommonJS export expected by old callers.

**How to apply:** Retain the narrow own-data-property patch and attribution for deepmerge until upstream has a verified fix. Legacy matcher and traversal adapters must delegate parsing and filesystem traversal to patched upstream code; verify callable defaults and real sync/callback consumers, not just direct matching. Never vendor the vulnerable implementation under a different name.

Use a narrow compatibility adapter when the maintained spreadsheet library
still requires legacy glob calls and the glob advisory has no legacy-line fix.

**Why:** Upgrading glob directly removes its callable callback API. Downgrading
the spreadsheet library is not a safe substitute for fixing traversal.

**How to apply:** Keep matching and ignore semantics upstream, test the advisory
with literal brace-containing roots, and exercise actual archive utilities and
Excel import/export. Do not claim old event-emitter support without implementing
and testing it.
