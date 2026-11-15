# Template variables and message values

Approved by the user: reusable template-to-field assignments belong in Templates.
Compose is for selecting recipients, record/date context and values, including
clearly labeled typed manual overrides. Existing automatic per-recipient values
remain available. No secrets or passwords are exposed.

## Contract

- Explicit shared catalog groups recipient, Riyadh calendar, attendance,
  customer, order, production and typed custom values.
- A separate additive table stores source keys per template/language, signed
  against the template body and identity. Meta synchronization does not overwrite
  assignments; changed structure requires reassignment.
- Save uses manager permission, audit metadata and optimistic concurrency.
- Compose sends mapping revision and typed slot values, never arbitrary field
  names or executable expressions. Server checks owning-module permissions on
  record search and resolution, even for supplied IDs or manual overrides.
- Recipient fields resolve individually. Selected customer/order/production
  records and manual values are shared across the explicitly selected recipients.
- Attendance uses a selected accounting date and the existing reporting engine;
  unfinished records never become confirmed hours. Overnight shifts belong to
  their start date. Ambiguous or absent data blocks sending.
- Preview and confirmation remain explicit. A short-lived authenticated preview
  binds mapping, input, actor and resolved messages; changed data requires a new
  preview. Existing attendance automation retains its legacy string contract.

## Verification and rollout

Exercise persistence/reload, synchronization invalidation, least-privilege reads,
forged values, typed validation, dates, incomplete attendance, individual
rendering, stale previews, queue retry/idempotency and responsive Arabic/English
interfaces. Use disposable PostgreSQL and browser API fixtures only for sending
tests. Apply only the additive development migration. Production schema changes,
publishing, automation activation and real sends require separate approval.
