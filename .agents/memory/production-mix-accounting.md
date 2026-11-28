---
name: Prospective production mix accounting
description: Approved accounting scope and limits of machine-wide FIFO mix traceability.
---

Raw warehouse cards use English material names even in the Arabic interface.
Their all-time outgoing total includes both manual issues and raw ingredients
debited for mixing. Mix corrections and cancellations reduce or increase that
net outgoing amount; returned ingredients are not new incoming receipts.

**Why:** the user explicitly approved including manual issues and mixing
together when adding per-material incoming/outgoing totals to the raw hall.
**How to apply:** retain the current balance and independent stock workflows;
do not derive all-time totals from a limited recent-voucher/history feed or
change material-name presentation on unrelated mixing/operator pages.

Production monitoring is administrator-only and consumption accounting is prospective only. Do not reconstruct historical consumption or opening stock; historical production may remain visible without tracked balances.

**Why:** the user explicitly chose new-only accounting instead of historical reconstruction.

**How to apply:** preserve the permanent activation boundary on reruns or restarts; published-database activation still needs separate approval.

Allocate film kilograms from the same machine's recorded mixes oldest-first. Shortages permit successful production with a warning, and later mixes must never silently cover an earlier shortage. Do not deduct raw inventory a second time when a roll consumes a mix.

**Why:** the user chose detailed oldest-mix-first consumption while allowing uncovered production; raw stock was already deducted by mixing.

**How to apply:** preserve recorded allocations and uncovered amounts across retries and refreshes. Do not turn this into blocking inventory validation or automatic deficit reconciliation without new approval.

A/B identity is factual metadata on mixes, not a claim about physical screw or layer dosing; the eligible machine mixes form one FIFO pool.

**Why:** the user excluded physical layer models and assumed ABA ratios.

**How to apply:** expose recorded screw identity alongside linked quantities without assigning film output to inferred layers or ingredients.

Mix edits and deletions are for system administrators and mixing managers only.
Ingredients and quantities may change, or a mix may be deleted from operational
history, only when it is provably unused. Consumed mixes and pre-tracking legacy
mixes permit notes-only edits.

**Why:** the user approved these safety controls when adding mix editing/deletion.
Absence of allocations does not prove that a mix predating tracking was unused.

**How to apply:** correct raw stock by the signed ingredient delta and retain
the original debit plus before/after audit records. Deletion is an audited
cancellation, not destruction of accounting history. Do not create stock
vouchers or recalculate existing roll allocations for a correction.

Correction-history access is restricted to explicit `admin` or `manage_mixing`
grants, not general production management or film operation. It is a read-only
audit view including cancellations, never permission to restore a mix.

**Why:** the user explicitly limited correction-history access and excluded
restoration or changes to deduction and FIFO consumption.

**How to apply:** preserve this boundary when extending audit navigation,
reports, or exports; broader mix-history viewing is not correction-audit access.

Deleting a customer order removes its roll-to-mix consumption links, not the
mixes, ingredients or raw-material issues. Preserve other orders' consumption.

**Why:** the user explicitly chose «حذف روابط الاستهلاك فقط» when extending
order deletion to all dependent production and warehouse records.

**How to apply:** apply this boundary to both single and bulk order deletion;
never infer that deleting an order physically returned raw materials to stock.
