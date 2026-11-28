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
credentials or send test messages to real users. The user approved attendance
confirmations after check-in and checkout, start reminders 30 minutes before
the shift, and end reminders 15 minutes before its end, in Riyadh time.
They explicitly chose preparation with automatic sending kept disabled.

**Why:** the user confirmed these timings and declined immediate activation.
**How to apply:** preserve disabled rollout and never treat approval of timing
as approval to activate sending or contact a real test recipient.

Optional attendance preparation must not interrupt ordinary WhatsApp sending
before its separate schema migration has been approved and applied.

**Why:** production schema changes are approved separately from this disabled
rollout, so the existing channel must remain usable during that interval.
**How to apply:** verify the ordinary queue against the pre-attendance schema
whenever adding shared dispatch checks for attendance automation.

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

The user chose to supply the Meta app secret through project Secrets rather
than copy it into the notification settings form.

**Why:** the user explicitly approved reading `META_APP_SECRET` directly on
the server, without revealing it or activating sending.

**How to apply:** keep project Secrets authoritative when configured; do not
silently replace that value through the ordinary settings form or duplicate
it into stored settings. Cloud API access tokens and webhook verification
tokens are separate credentials, not substitutes for the app secret.

The user also chose project Secrets for the webhook verification token.

**Why:** the user requested a system secret and supplied `META_VERIFY_TOKEN`
through the secure form.

**How to apply:** the configured environment token overrides the encrypted
legacy setting without copying it to the database. Never reveal it in the UI,
logs, or chat; the same token must be entered in Meta's webhook configuration.

The user requested using the updated project Secrets for WhatsApp credentials,
including the Cloud API access token.

**Why:** the project token passed read-only Meta checks while the separate
connector previously rejected its own token.

**How to apply:** prefer `META_ACCESS_TOKEN` when configured, retain the
connector only when it is absent, and never silently switch credentials after
a provider rejection. Updating secrets does not authorize test sends or
attendance activation.

The user chose the same WhatsApp phone number in development and production
and requested a retained inbound/outbound archive.

**Why:** the user explicitly selected the same-number option and wants reception
to continue when the development environment is not available.

**How to apply:** use the stable production webhook as the primary receiver,
with authenticated archive-only replication to development and durable cursors.
Never turn replicated archive events into send requests. Do not promise
permanent development uptime, recovery of unavailable historical conversations,
or permanent media-file storage when only media metadata has been retained.

The user chose production as the sole primary for automatic attendance sending,
and explicitly chose to retain the same number with cross-environment protection
rather than separate development and production numbers.

**Why:** the user confirmed both choices while considering how to prevent duplicate
attendance messages.

**How to apply:** keep production as the default automatic sender and fail closed
when cross-environment sending protection cannot be verified. This decision does
not authorize enabling automation, sending real messages or changing production.

For manual approved-template messages, assign variable meanings in Templates
and retain the mapping per template/language. Compose selects values and record
context, not variable meanings. Offer automatic recipient values alongside
explicitly labeled typed manual overrides and customer/order/production choices.

**Why:** after initially choosing automatic recipient fields, the user requested
moving assignment to Templates and explicitly approved “اعتمد مع إدخال يدوي”.
They requested shift, time/date/day, customer, order, production order, username,
work hours and overtime among an extensible catalog.
**How to apply:** preserve individual automatic recipient previews. Explain
that manual values and selected records are shared by the selected recipients.
Use owning-module permissions and the selected attendance accounting day;
never expose passwords/secrets or invent missing confirmed work/overtime.
