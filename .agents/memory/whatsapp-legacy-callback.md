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

For the handover to the current system, the user explicitly chose
production-only reception rather than a development archive mirror.

**Why:** the user selected “أوافق للإنتاج فقط” after reviewing that the alternative
would automatically copy incoming content into development.

**How to apply:** keep development archive replication off during this handover.
Do not restore it merely because the previous architecture used a mirror;
reenabling transfer requires a separate explicit approval.
