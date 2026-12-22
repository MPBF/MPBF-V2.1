---
name: ExcelJS tail rows in fixtures
description: Tail-row removal can silently fail when preparing import fixtures.
---

Do not assume ExcelJS `spliceRows` removed rows at the end of a worksheet.
Inspect the resulting values or explicitly clear the unwanted row values.

**Why:** In the installed ExcelJS runtime, splicing the last two rows left both
rows intact. A replacement-import browser fixture unexpectedly still included
an employee intended to be omitted.

**How to apply:** When building import tests, verify the actual worksheet before
asserting roster replacement. Blank entire rows are skipped by the parser and
are a deterministic way to create an omitted-row fixture.
