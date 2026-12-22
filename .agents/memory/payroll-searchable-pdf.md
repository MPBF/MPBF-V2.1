---
name: Searchable bilingual payroll PDFs
description: Local conversion, shared font metrics, and reader-specific Arabic extraction behavior.
---

Keep payroll PDF generation in the browser with local fonts, and measure report
pagination using the same fonts embedded in the downloaded document.

**Why:** Payroll contains private financial data; an external conversion service
is unnecessary. Different browser/PDF font metrics can silently move wrapped
names or totals beyond measured page boundaries.

**How to apply:** Preserve the existing saved-snapshot and permission flow.
Verify the actual downloaded PDF, not only browser printing or the iframe.
Test both Poppler and PDF.js extraction: Poppler consumes ActualText and applies
bidi processing, while PDF.js may use the shaped glyph Unicode map instead.
Normalize presentation forms narrowly with NFKC in extraction assertions and
retain visual inspection of mixed-direction text and numbers.
