---
name: Error logging privacy
description: Privacy boundary for central server error diagnostics.
---

Log only fixed event labels, recognized diagnostic codes and server-generated random trace IDs; never retain error messages, stacks, SQL, parameters or request content.

**Why:** ORM messages can embed full customer records and credentials, including deep causes and long parameter tails. Truncation or regex scrubbing cannot reliably remove them. Even a code-shaped arbitrary value could be a customer number.

**How to apply:** Extend diagnostic codes explicitly when needed, not by accepting arbitrary strings or digit patterns. Keep trace IDs independent of client headers. Use synthetic errors without importing application services or connecting to a database for privacy tests. Preserve safe response contracts and authorization behavior when changing logging.
