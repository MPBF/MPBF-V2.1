---
name: Monthly payroll policy
description: User-confirmed monetary payroll basis and requested input sources.
---

Add an HR tab named «مسير الرواتب الشهري» supporting actual-attendance retrieval, manual entry per employee, and monthly-record import with a downloadable template.

**Why:** The user explicitly requested these three input methods for the new payroll feature.

**How to apply:** Keep payroll inputs separate from original attendance records. The earlier restriction against introducing monetary payroll is superseded for this requested feature.

Net salary is basic salary + food allowance + other monthly allowances + overtime pay − absence deduction. Current new payroll must apply Saudi Labor Law Article 107: total actual hourly wage plus the configured basic-hourly premium (at least 50%), using Factory Settings daily basic hours and a 30-day month. Historical saved calculations retain their original formula. Calculate attendance shortfall daily rather than netting it against overtime, and deduct absence only once.

**Why:** The user originally selected the monthly/daily basis and later explicitly requested Article 107 and Factory Settings constants for new payroll, without changing historical snapshots.

Manual rewards are extra overtime hours; manual deductions are extra absence days or hours. They add to, rather than replace, reconciled attendance and require a reason and acting-user audit. Recalculating a draft must retain these adjustments. Approval freezes inputs and rules; approval and reopening require permissions separate from payroll editing.

**Why:** The user explicitly requested these financial adjustment and approval boundaries.

**How to apply:** Do not model rewards as arbitrary currency, silently replace attendance with manual quantities, or recompute approved snapshots using newer factory constants.

The original assigned-shift workday rule is superseded by the owner's final daily-session instructions: attendance no longer requires a shift assignment. See the approved policy in `docs/daily-attendance-sessions.md`.

**Why:** The owner later supplied final implementation instructions that explicitly replaced fixed shift eligibility and calendar rules.

**How to apply:** Preserve the monetary rate parameters independently of attendance entitlement; do not restore shift-based absence or deduct the reserved break from a complete ordinary day's salary.

The owner explicitly reconfirmed that a complete ordinary attendance day earns seven basic hours without salary shortfall, including seven hours worked without a break.

**Why:** When asked whether counting the full day as seven basic hours matched the intended policy, the owner answered «نعم، الاحتساب صحيح».

**How to apply:** Preserve this entitlement when reviewing attendance or aligning payroll calculations; do not change the full-day requirement to eight net hours.

Food and other allowances are monthly salary components; the later approved absence rule below supersedes the original no-proration rule. Approved leave is excluded from automatic absence deductions and presented for paid/unpaid review. Payroll has separate permissions from attendance access. Attendance retrieval, manual daily entries and monthly Excel import operate on separate payroll records; refreshing attendance must not overwrite manual edits without confirmation.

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
Overtime still uses basic salary only. Absence deductions follow the later
approved all-components rule below.

**Why:** The user selected linking salary profiles to new payroll and approved
leaving existing saved or approved payroll amounts unchanged.

**How to apply:** Use defaults only when initializing a new employee entry.
Missing other allowance in historical snapshots means zero, never the current
salary profile amount. Old four-column Excel files must preserve existing
other allowances rather than clear them or borrow today's defaults.

The payroll import template must have three columns only: user, monthly total
overtime hours, and monthly total absence days (fractional days allowed).
Overtime = basic ÷ 30 ÷ 8 × overtime hours × 1.5.
Absence deduction = (basic + food + other allowances) ÷ 30 × absence days.
Net pay = all salary components + overtime − absence deduction.

**Why:** The user explicitly requested and approved this simplified monthly
model and confirmed that absence must reduce both basic salary and allowances.

**How to apply:** Keep imported monthly aggregates independent of original
attendance; never fabricate dated daily entries from them. Use saved payroll
salary components for existing entries and salary-register defaults for new
ones. Preserve previously saved financial calculations until an explicit
preview/recalculation. Apply the new deduction base to daily/manual/attendance
recalculations too, not only aggregate imports.

The user approved a compact monthly workspace with exactly seven main columns:
serial, user, attendance days, overtime hours, absence days, overtime pay and net
salary. Attendance days mean 30 minus absence days, not counted attendance stamps.
Overtime and absence are editable inline, with individual employee entry and
explicit saving.

**Why:** The user requested rebuilding the payroll tab and explicitly selected
«30 ناقص أيام الغياب» and «اعتماد التصميم والاستبدال».

**How to apply:** Excel import replaces the selected month's roster with valid
populated file rows only after a preview identifying additions, changes and
removals and explicit confirmation. Do not automatically include omitted users;
never delete their accounts, salary profiles, attendance or other months.

Printed payroll deduction cells show the financial deduction with the number of
absence days beneath it, but no per-employee deduction formula. Center both
employee names and render them bold; tailor column widths and use smaller
vertical page margins while retaining factory branding.

**Why:** The user later explicitly asked to restore absence days beneath the
deduction and requested these report layout changes, superseding the earlier
financial-value-only presentation.

**How to apply:** Keep monetary calculations unchanged. Show saved monthly
absence totals (including fractions), or legacy deduction minutes as days;
preserve searchable Arabic and real PDF pagination.

The saved-payroll print action opens a browser preview first. Printing happens
only through the preview's Print button, never automatically on opening.

**Why:** The user explicitly asked for immediate browser preview followed by
printing.

**How to apply:** Open the preview synchronously during the click to avoid popup
blocking, fetch the current saved snapshot under existing permissions, keep
preview controls off printed pages, and report blocked/failed previews clearly.

Place the «الرواتب» salary-and-allowance register in Administration, while
keeping the monthly payroll workspace in Human Resources.

**Why:** The user explicitly requested moving the «الرواتب» tab from Human
Resources to Administration.

**How to apply:** Preserve payroll read/write permissions rather than requiring
user-management rights or granting additional administration tabs.

Do not show the aggregate totals strip or the visible phone-scrolling hint above
the monthly payroll table.

**Why:** The user requested removing both to leave more space for the records.

**How to apply:** Keep the employee table and financial calculations, exports
and reports intact; this is a workspace presentation preference.

Employee addition belongs inside the monthly payroll table, using the same
aligned columns as existing entries. Show at least ten rows, including usable
blank input rows, and keep a blank input row available as the roster grows.

**Why:** The user explicitly approved «أسطر إدخال داخل الجدول» rather than
decorative empty rows or the separate employee-add form.

**How to apply:** Unsubmitted rows are drafts only, not payroll employees or
exportable records. Preserve independent row inputs when adding another employee
or saving submitted payroll entries; never silently include blank rows.

Keep these table rows compact, omit the repeated «المستخدم الجديد» caption,
and place the employee's action button beside their name rather than below it.

**Why:** The user accepted the unified input table and explicitly requested
these density adjustments.

**How to apply:** Preserve accessible field names and usable controls while
reducing repeated labels and vertical padding.

The monthly workspace has three main actions: «استيراد سجلات الحضور»,
«إفراغ» and «حفظ». Attendance import stages daily-derived monthly overtime and
absence totals in an editable draft, with confirmation before replacing current
inputs. Keep incomplete days pending for explicit review rather than assuming
their hours. Excel, printing and refresh remain in supporting tools.

**Why:** The user explicitly approved this simpler workflow, including retaining
manual editing and the existing confirm-before-save protection.

Clearing removes all month-roster rows from the draft and retains ten usable
input rows. «إزالة من المسير» removes one employee from that month's draft.
Both require confirmation and take effect in saved payroll only after confirming
Save; neither deletes employee accounts, salary profiles or original attendance.
Keep approved-month locks intact and narrow the user and monetary columns.

**Why:** The user explicitly requested and approved these deletion boundaries and
the more compact table.

The «يظهر في الحضور» checkbox also controls monthly payroll visibility. When
unchecked, hide the employee from attendance records, new and saved payroll,
financial revision displays, selection lists, imports, templates, reports,
printing and exports. A salary profile or historical record is not an exception.
The salary-and-allowance register itself remains independent.

**Why:** The user explicitly selected «إخفاؤه من السابق والجديد» after being told
that displayed and printed historical totals would exclude the hidden employee.

**How to apply:** Hide rows and their contribution to displayed totals without
deleting original attendance or financial snapshots. Saving or clearing the
visible roster must preserve hidden saved entries; restoring the checkbox must
make retained records visible again. Recheck eligibility before committing an
older payroll or attendance-import preview.

Round both monthly quantities (overtime hours and absence days) and monetary
payroll amounts (overtime pay, absence deduction, and net salary) to the
nearest whole number across all saved and new payroll months, including Excel
imports, attendance pulls, inline edits, exports, and printed/PDF reports.

**Why:** The user explicitly requested rounding decimal fractions to the
nearest whole number for both monetary amounts and imported/calculated hours
and days across all saved and new payroll months.

**How to apply:** Round total overtime minutes to whole hours and deduction
minutes to whole days before computing money, then round overtime pay, absence
deduction, and net salary to the nearest whole SAR while keeping `.00` decimal
text on the wire for schema compatibility.

Across all saved and new payroll months (superseding the earlier Article 107 total-wage overtime formula and v1 basic-only absence rule):
- Absence deduction applies to basic salary plus all allowances: `(basic + food + other) ÷ 30 × absence days`.
- Overtime pay is calculated on basic salary ONLY: `(basic ÷ 30 ÷ dailyBasicHours) × overtimeMultiplier × overtimeHours`.

**Why:** On 2026-12-16, the user explicitly instructed that basic salary and allowances must be affected by absence, overtime must be calculated on basic salary only, and this formula must apply to all saved and new payroll months.

**How to apply:** Keep both `shared/payroll-summary.ts` and `server/payroll-engine.ts` aligned to this single formula for all calculation versions, and reflect it accurately in Excel templates, printed reports, and Factory Attendance Settings descriptions.
