---
name: WhatsApp attachment retention policy
description: Owner-approved permanent private retention and activation boundaries.
---
Keep WhatsApp attachment retention permanent, with no automatic deletion, a
25 MiB per-file limit and a 10 GiB aggregate storage allocation.

**Why:** the owner explicitly approved these limits and permanent retention after
reviewing access permissions, retention alternatives and usage-based costs.

**How to apply:** capture only new primary-production webhook media after
activation; do not backfill historical files or persist a second binary copy
in development. Production schema changes and live-media activation still need
separate approval. Verification must use synthetic files and never imply
permission to read real conversations, download real attachments or send messages.
