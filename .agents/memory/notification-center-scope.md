---
name: Notification center scope
description: User-approved notification rollout, integration boundaries and conservative sending policy.
---

Build the main Notifications and Alerts center around WhatsApp Business API
first. SMS and internal notifications are later stages, not active channels.
The admin API Keys area must support both inbound access keys and outbound
service connection definitions.

**Why:** the user explicitly requested a dedicated main page and both kinds of
integration management before implementing further notification channels.

**How to apply:** keep unavailable channels clearly labeled. Do not interpret
the center's presence as permission to activate attendance schedules, send
credentials or send test messages to real users. Both attendance confirmations
and reminders are requested, but their timing defaults and activation still
need agreement.

Unknown provider outcomes must not be silently retried. A received HTTP success
is acceptance, not confirmed delivery.

**Why:** duplicate employee notifications and false delivery claims are unsafe
for administrative messaging; external messages can incur fees.

**How to apply:** keep recorded consent and explicit send confirmation, and
verify delivery through authenticated provider events. Do not use a generic
connection definition as an unrestricted server-side proxy.
