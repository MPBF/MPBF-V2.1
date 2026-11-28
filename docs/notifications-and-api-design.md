# Notifications and API integration management

User-approved scope: a main Notifications and Alerts page, WhatsApp first; SMS
and internal notifications explicitly unavailable until separately implemented.
An admin-only API Keys tab manages both scoped inbound credentials and outbound
connection definitions. Preserve all existing customer, production and HR data.

WhatsApp uses the authorized Replit Meta connector, configured WABA and phone
IDs, approved text-body templates, explicit recorded consent, preview and final
confirmation. Templates can be synchronized and submitted for Meta review.
Delivery is durable, queued, idempotent per request, and verified by signed Meta
webhooks. Provider acceptance is not delivery. Ambiguous network outcomes are
not automatically retried. External sending defaults to disabled. No real
messages are sent during development verification.

Inbound keys are random, displayed once, stored hashed, expiration/revocation
controlled, rate-limited and limited to dedicated read-only user, order and
production endpoints. They never bypass the normal application session system.
Outbound credentials are encrypted with domain-separated authenticated
encryption and never returned by list/detail endpoints. Generic definitions
are saved for future adapters; arbitrary URLs are never fetched by the server.

The first implementation does not activate attendance schedules or account
password delivery. These require separately approved rules. Existing passwords
are never retrieved or transmitted.

Implementation order: additive schema/migration and shared contracts; backend
services/routes/worker/webhook and credential boundaries; parallel frontend
implementation; focused isolated tests, typecheck/build and preview checks.
Only the development database is migrated here; production migration is not
performed automatically.
