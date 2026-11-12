# Notifications and API integration operations

## WhatsApp setup

Use the Notifications main page, then WhatsApp connection. Authorization comes
from the configured WhatsApp Business connector, not from an access token
copied into a general-purpose connection definition.

Supply the WABA ID and sending phone-number ID. These are Meta resource IDs,
not the business's telephone number. Configure the app secret and an
unpredictable webhook verification token using the password fields.
Configure `/api/notifications/webhook` in Meta against the actual deployed
origin and subscribe to the messages webhook field. Do not use a development
origin for a permanent production webhook.

Test account connectivity (read-only), synchronize templates, record each
recipient's actual WhatsApp consent, then enable sending explicitly.
Submission of a template is not approval; Meta controls template approval.
Only supported approved text-body templates can be sent.

Preview and final confirmation enqueue a durable batch. An acceptance response
is not proof of delivery. Signed webhooks move messages to sent/delivered/read.
Unknown network outcomes and interrupted sends are not automatically retried,
because doing so could send duplicate messages. Review them with the provider.
Cancellation only applies to queued messages. The worker sends at most one
message per 6.5-second tick; this intentionally favors operational safety over
bulk throughput.

Consent is tied to the normalized current telephone number; changing a user's
phone requires fresh consent. Attendance/account classifications organize
messages only; no attendance automation or password delivery is active.

## API keys and outgoing connection definitions

The admin tab lists read-only integration scopes and dedicated endpoints.
Issued tokens are displayed once; store them in a password/secret manager.
They expire and can be revoked; deactivating or removing admin authority from
the issuer also disables access. The rate limit is 120 requests/minute per key.
Normal session-protected endpoints do not accept these credentials.

External connection definitions are configuration for future adapters. Enabling
a definition does not fetch its URL or synchronize data. Secrets cannot be
read back through the API. Edit with a blank secret to preserve the value,
replace it explicitly, or delete the definition to remove it.

Credential encryption is domain-separated AES-256-GCM using SESSION_SECRET.
During rotation retain the prior secret as SESSION_SECRET_PREVIOUS until saved
connections and WhatsApp webhook secrets have been re-saved with the new key.
Do not discard a previous key before encrypted values have been migrated.
No token values or credential contents belong in logs or screenshots.

## Schema and verification

The checked-in additive migration is
`migrations/0024_notifications_integrations.sql`.
The development-only runner is `npx tsx scripts/apply-notifications-migration.ts`.
It does not alter existing business records. Apply the migration to production
through the project's approved migration flow; this work does not run it there.

Unit tests: `tests/integration-security.test.ts`.
Isolated database tests: `tests/notifications-api.integration.test.ts`, opt-in
only with a disposable local socket named `/tmp/notifications-test-*`.
`node scripts/check-notifications-ui.cjs` runs a production-built UI against
in-memory HTTP fixtures, never live provider or application database writes.
