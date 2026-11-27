---
name: Mobile layout viewport checks
description: Avoid hiding horizontal overflow when Chromium expands the emulated mobile viewport.
---

Compare content bounds and scroll width with the document's layout viewport, not `innerWidth` alone, in emulated mobile checks.

**Why:** mobile Chromium expanded `innerWidth` to fit an overflowing wide table. Comparing the table with that expanded value falsely reported a passing phone layout.

**How to apply:** use `document.documentElement.clientWidth`, retain the requested device width, allow for desktop scrollbars, and separately check the document's scroll width and the target's bounds.
