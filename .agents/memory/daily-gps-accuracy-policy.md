---
name: Daily GPS accuracy policy
description: Approved direction for unifying GPS accuracy enforcement across open daily attendance sessions.
---

On 2026-12-09, the user approved unifying GPS accuracy enforcement for new open
daily attendance sessions when geofencing is enabled, to be implemented in a
separate follow-up task rather than during the review.

**Why:** Open daily sessions previously checked distance without enforcing the
configured GPS accuracy threshold, unlike scheduled/constrained shifts. The user
reviewed the false-rejection impact (including missed checkouts needing HR
correction) and approved the unified policy direction.

**How to apply:** When implementing the follow-up, apply the threshold to all
four actions of new geofenced daily sessions only, freeze enforcement in the
session snapshot so open pre-change sessions finish under their original rule,
keep distance independent (never add accuracy to radius or add a geofence
bypass), preserve historical attendance and payroll, and use synthetic GPS
readings in all tests.

Update (2026-12-09): The user requested flexibility for desktop/computer
check-ins and explicitly chose adding a Factory Settings toggle
(`gpsAccuracyEnforced`, default `true`) to turn GPS accuracy enforcement on or
off while keeping site-radius checks and per-session snapshot freezing intact.
