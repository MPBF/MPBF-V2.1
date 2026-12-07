---
name: Replit SQL console transaction batches
description: Manual SQL console rejects explicit transaction commands and wraps selected statements itself.
---

For SQL handed to the user for Replit's SQL console, omit explicit `BEGIN` and `COMMIT`; instruct them to select all statements and run together as one batch.

**Why:** The console rejected explicit transaction commands with: "To run statements in a transaction - select multiple statements and run, SQL Console will automatically wrap them in a transaction(batch)."

**How to apply:** This is a manual-console behavior, not a change to the executeSql callback contract. Keep related destructive operations in one selected batch, never instruct separate runs.
