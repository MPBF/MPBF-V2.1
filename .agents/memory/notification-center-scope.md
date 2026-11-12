---
name: Notification center scope
description: User-approved notification rollout, integration boundaries and conservative sending policy.
---

Build the main Notifications and Alerts center around WhatsApp Business API
and the separately approved private internal inbox. SMS remains outside the active scope.
The admin API Keys area must support both inbound access keys and outbound
service connection definitions.

**Why:** the user explicitly requested a dedicated main page and both kinds of
integration management, then approved implementing the deferred internal channel.

**How to apply:** keep unavailable channels clearly labeled. Do not interpret
the center's presence as permission to activate attendance schedules, send
credentials or send test messages to real users. Both attendance confirmations
and reminders are requested, but their timing defaults and activation still
need agreement.

Personal notification access must not grant access to global WhatsApp logs or
employee phone lists. Internal alerts remain separate from self-service employee
messages. Preserve the existing warehouse-only two-page restriction; those
accounts are not eligible internal-alert targets while that restriction applies.

**Why:** personal inbox privacy and the earlier warehouse role boundary are
independent requirements; adding a channel does not authorize expanding either.

**How to apply:** test minimum reader and internal-sender permissions separately
from external-channel permissions, and keep recipient eligibility consistent
with actual inbox access.

Unknown provider outcomes must not be silently retried. A received HTTP success
is acceptance, not confirmed delivery.

**Why:** duplicate employee notifications and false delivery claims are unsafe
for administrative messaging; external messages can incur fees.

**How to apply:** keep recorded consent and explicit send confirmation, and
verify delivery through authenticated provider events. Do not use a generic
connection definition as an unrestricted server-side proxy.
