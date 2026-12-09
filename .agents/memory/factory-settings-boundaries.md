---
name: Factory settings boundaries
description: Safety decisions for site removal and legacy factory policy options.
---

Reject removal of a factory site that a shift still explicitly allows; require
an intentional HR reassignment rather than automatically deleting references.

**Why:** An empty allowed-sites list inherits the factory defaults. Cleaning up
the last reference could silently expand where employees may record attendance.

**How to apply:** Preserve the draft on rejection. Do not turn site removal into
permission expansion or a rewrite of historical attendance snapshots.

New sites must have independent, stable identities, never IDs derived from their
position in an editable list.

**Why:** Removing a linked site and adding an unrelated replacement at the same
position could reuse the old identity and silently redirect the shift's location
constraint even when the removal check runs inside a transaction.

**How to apply:** Preserve a new site's identity across retries, and treat an
omitted identity at a write boundary as new rather than a positional replacement.

Preserve inactive legacy options without presenting them as effective controls.
Keep factory policy saves independent of identity saves and saved payroll.

**Why:** The requested simplification must not imply inactive options affect
calculations or make an unrelated identity edit change attendance defaults.

**How to apply:** Trace actual consumers before exposing a setting. Compatibility
storage is not evidence that a setting affects current behavior.
