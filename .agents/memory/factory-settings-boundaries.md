---
name: Factory settings boundaries
description: Safety decisions for central factory locations and legacy factory policy options.
---

Attendance locations are managed exclusively in Factory Settings (Administration) and apply uniformly to all shifts and daily sessions; shifts never define or override allowed sites.

**Why:** The user explicitly requested removing per-shift location assignment and restricting location management to Factory Settings.

**How to apply:** Ignore/clear per-shift site fields on shift writes, clear legacy `allowed_site_ids` when factory sites are removed, and keep existing open sessions on their frozen `policy_snapshot`.

New sites must have independent, stable identities, never IDs derived from their position in an editable list.

**Why:** Positional identities can collide across edits or retries.

**How to apply:** Preserve a new site's identity across retries, and treat an omitted identity at a write boundary as new rather than a positional replacement.

Preserve inactive legacy options without presenting them as effective controls.
Keep factory policy saves independent of identity saves and saved payroll.

**Why:** The requested simplification must not imply inactive options affect calculations or make an unrelated identity edit change attendance defaults.

**How to apply:** Trace actual consumers before exposing a setting. Compatibility storage is not evidence that a setting affects current behavior.
