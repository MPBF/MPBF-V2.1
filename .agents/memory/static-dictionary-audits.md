---
name: Static dictionary audits
description: Keep static configuration audits consistent with runtime dictionary values.
---

Keep translation entries in literal dictionaries. Static configuration audits must fail explicitly on unsupported executable statements, rather than silently auditing only the initial value.

**Why:** A dictionary mutated after its declaration produced valid runtime translations but an incomplete audit report, while the audit incorrectly reported no dictionary errors.

**How to apply:** When extending dictionary definitions or their audit, preserve the literal-only convention and verify that unsupported mutations are rejected. Do not relax the tests to accept a mismatch between audited and runtime values.

Preserve intentional context-specific English wording instead of replacing all
occurrences of a shared Arabic label with one generic translation.

**Why:** The same Arabic label can describe distinct things (for example, an
uncovered quantity versus its portion). Presence-only coverage misses this, and
normalizing the wording globally would change unrelated screens.

**How to apply:** Match local bilingual copy exactly against the final merged
dictionary. Record contextual exceptions explicitly, keep generic translations
and merge priority intact, and reject stale exceptions when local copy moves or
changes.

Do not copy valid colocated bilingual screen text into the initial dictionary
just to satisfy coverage. Coverage must be proven per literal occurrence, not
by exempting an Arabic key everywhere because one local translation exists.

**Why:** lazy screens already carry their English copy; duplicating it in the
login resource wastes the narrow load budget, while key-wide exemptions conceal
untranslated uses of the same Arabic text elsewhere.

**How to apply:** validate the local language-selection implementation and both
literal values, compare registered terms exactly, and keep context reviews
file-scoped, value-specific and stale-checked outside the client bundle.

An i18next `defaultValue` is used only for missing keys; it does not override a
registered generic translation.

**Why:** a correct local English phrase can appear in source but never reach the
screen when a generic dictionary entry shadows the fallback.

**How to apply:** when local copy is authoritative, select that language's literal
before interpolation, and test actual runtime output for collisions.

Apply English-template safety checks before interpolation, not to the completed
message.

**Why:** Arabic business names can legitimately appear inside an English
confirmation. Rejecting the full rendered string removes the action and target
from destructive-action prompts while leaving the action executable.

**How to apply:** distinguish missing/invalid English templates from interpolation
values, and regression-test deletion confirmations with Arabic entity names.
