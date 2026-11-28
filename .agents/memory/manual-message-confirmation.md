---
name: Manual message confirmation
description: Why preview verification and saved-batch recovery have different boundaries.
---

Require a user-bound, signed preview for the first manual batch commit, but recover an identical saved batch before checking preview expiry or current source data.

**Why:** a lost HTTP response can hide a successful commit. Requiring a new preview and intent to recover that result risks duplicate external messages. An unchanged saved intent must recover its original outcome, never regenerate text from newer records.

**How to apply:** preserve sender authorization and exact intent ownership on retries. A definitive stale-preview rejection may clear confirmation and request a fresh preview; ambiguous network failures must retain the same intent. Keep internal attendance preparation compatible without treating it as approval to activate automated sending.
