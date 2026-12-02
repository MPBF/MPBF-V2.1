---
name: Monthly payroll policy
description: User-confirmed monetary payroll basis and requested input sources.
---

Add an HR tab named «مسير الرواتب الشهري» supporting actual-attendance retrieval, manual entry per employee, and monthly-record import with a downloadable template.

**Why:** The user explicitly requested these three input methods for the new payroll feature.

**How to apply:** Keep payroll inputs separate from original attendance records. The earlier restriction against introducing monetary payroll is superseded for this requested feature.

Net salary is basic salary + food allowance + other monthly allowances + overtime pay − absence deduction. Divide basic salary by 30 to value a day. Eight work hours count as one day; hours above eight are overtime. Calculate each day separately, not by netting hours across the month. Overtime hourly pay is 1.5 times the ordinary hourly rate. Deduct partial-day shortfall hours as well as full-day absence.

**Why:** The user explicitly selected a monthly salary, daily calculation, a 30-day divisor, and an overtime multiplier of 1.5.

Absence is assessed only on workdays according to the employee's assigned shift.

**Why:** The user explicitly selected «أيام العمل حسب وردية الموظف».

**How to apply:** Preserve those confirmed parameters; do not infer financial deductions from every empty calendar day.

The user approved a fixed monthly food allowance without automatic proration. Approved leave is excluded from automatic absence deductions and presented for paid/unpaid review. Payroll has separate permissions from attendance access. Attendance retrieval, manual daily entries and monthly Excel import operate on separate payroll records; refreshing attendance must not overwrite manual edits without confirmation.

**Why:** The user explicitly approved the proposed payroll design including these safeguards.

**How to apply:** Show daily detail and import previews, flag incomplete attendance rather than inventing hours, and preserve original attendance records.

Changing a worked day's input source must preserve its trusted scheduled versus
unscheduled designation; editing money, hours or review notes alone must not
invent a shortfall deduction for unscheduled attendance.

**Why:** an unchanged spreadsheet round-trip otherwise treated two hours of
unscheduled work as a scheduled day and introduced six hours of deductions.

**How to apply:** verify calculated deductions and net pay across import/export
and manual review, not only preservation of visible salary and hour fields.

Payroll approval and locking must be explicit, never automatic. Reopening requires authorization and a mandatory reason. These financial actions must not change existing amounts or original attendance movements.

**Why:** The user explicitly required protecting approved payroll while keeping financial revisions independent from attendance.

**How to apply:** Do not make saving, importing or attendance synchronization implicitly approve a payroll month; preserve safe recovery of an already committed save without treating recovery as a new edit.

The user approved a separate «رواتب المستخدمين» register for basic salary,
food allowance and other monthly allowances, linked to new payroll entries.
These are default suggestions, not live references from saved monthly payroll.
Allowances are fixed monthly additions; overtime and deduction rates still use
the basic salary only.

**Why:** The user selected linking salary profiles to new payroll and approved
leaving existing saved or approved payroll amounts unchanged.

**How to apply:** Use defaults only when initializing a new employee entry.
Missing other allowance in historical snapshots means zero, never the current
salary profile amount. Old four-column Excel files must preserve existing
other allowances rather than clear them or borrow today's defaults.
