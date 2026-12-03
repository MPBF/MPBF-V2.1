---
name: Mobile layout viewport checks
description: Avoid hiding horizontal overflow when Chromium expands the emulated mobile viewport.
---

Compare content bounds and scroll width with the document's layout viewport, not `innerWidth` alone, in emulated mobile checks.

**Why:** mobile Chromium expanded `innerWidth` to fit an overflowing wide table. Comparing the table with that expanded value falsely reported a passing phone layout.

**How to apply:** use `document.documentElement.clientWidth`, retain the requested device width, allow for desktop scrollbars, and separately check the document's scroll width and the target's bounds.

Screen-reader-only labels absolutely positioned inside wide scrollable tables
need a bounded positioning ancestor; otherwise their static position can escape
the scroll container and expand the RTL document.

**Why:** A payroll table's hidden labels caused phone document overflow despite
the visible table being correctly contained.

**How to apply:** Prefer a single accessible name through `aria-label` when a
visible column header already supplies context, or explicitly contain hidden
labels. Verify the document width rather than only the table's scroll region.
