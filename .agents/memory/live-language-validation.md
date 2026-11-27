---
name: Live-language validation
description: Keep open-form validation and localized selections responsive without discarding drafts.
---

Store local validation as source keys or bilingual message data, and select the
display language when rendering, not when the error occurs.

**Why:** Switching language with a form open can translate headings but leave an
already-visible validation error in the old language. Re-submitting after the
switch hides that regression instead of testing it.

**How to apply:** Test the same visible error through both language directions
without resubmitting or remounting. Keep all draft values and semantic selection
identities intact; a selected entity's translated display name may change, but
its ID must not.
