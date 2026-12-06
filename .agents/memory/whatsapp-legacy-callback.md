---
name: Legacy WhatsApp callback ownership
description: User-confirmed ownership of the older WhatsApp reception domain and handover boundary.
---

The user identified `m.modplastic.com` as their previous system. At the start of
the handover, Meta's WhatsApp callback pointed to that system's
`/api/notifications/webhook/meta` endpoint; this is historical, not a claim about
the current Meta configuration.

**Why:** the user explicitly clarified that the configured receiver belongs to
their previous system, after outbound sending from the current system succeeded.

**How to apply:** recheck Meta's current callback before future reception work.
Do not treat successful outgoing delivery as proof of incoming routing. Moving
the callback is a handover that can interrupt the previous receiver and requires
explicit approval, a rollback plan and a decision on archive replication.

Keep production as the primary webhook receiver. The user now requires
development and production data isolation, including stopping WhatsApp archive
synchronization with the preview. Preserve previously copied messages.

**Why:** after previously approving the preview mirror, the user explicitly
selected “إيقاف مزامنة واتساب أيضًا” when asked about full data separation.

**How to apply:** keep archive replication off without changing Meta reception
or deleting old archive rows. Never reenable it merely because credentials
remain configured; a future reactivation needs explicit approval.

When reconnecting an old mirror, a successful synchronization timestamp alone
does not establish that the inbound archive is complete.

**Why:** an old saved pull cursor was already ahead of inbound events absent
from the development journal, so a successful empty pull left them invisible.

**How to apply:** compare journal boundaries and aggregate direction counts.
If the same approved primary contains missed earlier events, replay its journal
through the existing deduplicating importer rather than deleting archived rows.

Journal pagination must order by the qualified numeric source column, not an
unqualified output alias cast to text.

**Why:** PostgreSQL resolves `ORDER BY id` to a selected `id::text` alias,
placing 10 before 2. The mirror correctly rejects that response as an invalid
cursor; removing its monotonicity check would risk skipping messages.

**How to apply:** qualify numeric ordering in both push and pull journal reads
and test across the 9-to-10 boundary. A source-side query correction must reach
the primary before restarting the mirror can recover earlier missing events.
