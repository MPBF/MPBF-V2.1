---
name: Monthly payroll policy
description: User-confirmed monetary payroll basis and requested input sources.
---

Add an HR tab named «مسير الرواتب الشهري» supporting actual-attendance retrieval, manual entry per employee, and monthly-record import with a downloadable template.

**Why:** The user explicitly requested these three input methods for the new payroll feature.

**How to apply:** Keep payroll inputs separate from original attendance records. The earlier restriction against introducing monetary payroll is superseded for this requested feature.

Net salary is basic salary + food allowance + overtime pay − absence deduction. Divide basic salary by 30 to value a day. Eight work hours count as one day; hours above eight are overtime. Calculate each day separately, not by netting hours across the month. Overtime hourly pay is 1.5 times the ordinary hourly rate. Deduct partial-day shortfall hours as well as full-day absence.

**Why:** The user explicitly selected a monthly salary, daily calculation, a 30-day divisor, and an overtime multiplier of 1.5.

**How to apply:** Preserve those confirmed parameters. Treatment of paid/unpaid leave, food allowance proration, and the workday calendar still needs confirmation; do not infer financial deductions from empty attendance days.
