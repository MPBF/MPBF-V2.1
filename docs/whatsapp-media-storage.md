# Private permanent WhatsApp attachments

## Approved policy

The owner approved permanent retention, **25 MiB per file**, and a **10 GiB
aggregate attachment allocation** on 2026-11-13. There is no automatic deletion.
Exceeding either limit must leave the message and metadata intact and show that
the binary was not saved. Images, audio, video and documents use an explicit MIME
allowlist; HTML, SVG, executable content and unexpected types are rejected.

Only new, directly verified production webhook messages received after activation
are eligible. Existing metadata is not a historical-download authorization.
Development does not capture media even when its database was copied from
production. Replicated webhook events never enqueue downloads in either environment.

**This implementation remains disabled.** No production migration, live media
read, Meta change, real message send or storage operation was performed as part of
its synthetic verification.

## Setup and separate activation approval

1. Review and apply `migrations/0027_whatsapp_media.sql` after the existing
   notification and archive migrations. It adds only new tables and initializes
   an explicitly disabled policy. The existing development-only
   `scripts/apply-whatsapp-archive-migration.ts` includes it. Never run startup DDL
   or a broad schema push. Applying production schema needs separate approval.
2. Confirm that the production app has access to its configured default private
   App Storage bucket. The `@replit/object-storage` SDK uses that bucket. No public
   object endpoint, signed link, client-side storage credential or binary database
   column is used. Do not configure public access or an unauthenticated bucket proxy.
3. Confirm the project's server-side `META_ACCESS_TOKEN` has access to the
   configured WhatsApp phone's media. The existing Graph provider uses that token;
   authenticated CDN reads require it too. A Graph-only connector is not a CDN
   authorization fallback. Never print or copy credentials into archive/settings.
4. After **separate explicit approval to fetch real attachments**, enable only the
   production policy row with `enabled=true, activated_at=clock_timestamp()`.
   The activation date is prospective. Disabling only sets `enabled=false`;
   retain its date and already stored files. This is independent of the outbound
   sending switch and must never enable sending.
5. Confirm production processing stays available long enough to drain its durable
   queue. The worker processes one job per instance at a time, ticking every five
   seconds, and resumes pending jobs on a later running instance. Background
   timers do not guarantee uptime in a sleeping deployment; media that Meta no
   longer provides cannot be recovered merely from its identifier.
6. After separate approval, verify with a designated non-sensitive incoming media
   sample. Until then use only the synthetic tests below.

Schema installation and enabling the policy are not automated by merge/startup.
The setup checklist is not approval to run it against a published database.

## Access and mirror model

`GET /api/notifications/whatsapp/history/:id/attachment` passes the same
WhatsApp permission middleware as the archive: `view_alerts`, `manage_whatsapp`,
`send_notifications` or `admin`. `view_notifications` and `manage_alerts` alone
do not permit global WhatsApp attachments. The current configured phone and
non-superseded archive record are checked again for each download.

In production, the server reads its opaque private object key and checks the
stored byte count and SHA-256 before returning bytes. It sets attachment
disposition, `nosniff`, a sandbox CSP and private/no-store caching. No untrusted
filename is used and no media is automatically embedded. Documents are **not**
virus-scanned; signature/type checking is not a malware guarantee. Users should
only open downloads they trust.

Development serves downloads through its ordinary permission-checked endpoint,
then calls the fixed production `/api/notifications/bridge/media?key=...`
endpoint with the existing dedicated archive-sync secret. The primary repeats
phone/record checks. That service credential intentionally permits archive
replication and attachment reads, not sends or arbitrary URLs; protect/rotate it
accordingly. The browser sees neither primary/CDN URLs nor credentials. Only
bounded transient buffers are used; no second binary is persisted in development.
Mirror rows say to check the primary, not that the primary has certainly saved it.
Unstored/expired/unavailable primary attachments return a clear failure.

## Download and storage safety

- IDs and Graph version are validated. Media metadata is fetched from the fixed
  authenticated Graph origin, with the configured `phone_number_id`.
- Only Graph-returned `https://lookaside.fbsbx.com/whatsapp_business/attachments/`
  URLs are accepted. Webhook URLs are never fetched. Redirects, other paths/hosts,
  credentials, non-default ports and fragments are rejected.
- DNS lookup accepts only public IPv4 addresses and pins the connection to the
  validated address while keeping TLS verification against the Meta hostname.
  Private, link-local, loopback, mapped IPv6 and other reserved addresses fail
  before the bearer token is sent.
- Provider size and streamed size are bounded. MIME, a minimal file signature,
  byte count and SHA-256 must agree with the authenticated metadata.
- Storage keys are random internal identifiers, not URLs or original filenames.
  API-visible content metadata removes link/URL, path and credential fields.
- A transaction-scoped global lock reserves up to 25 MiB **before** each fetch.
  Stored jobs replace that reservation with actual size. Parallel instances cannot
  exceed the 10 GiB allocation. This conservative reservation may reject a small
  file when less than 25 MiB remains.
- Download failures before upload can retry up to three times. Interrupted
  downloads recover after five minutes, with a lease to fence late completions.
  Upload failures/timeouts or interrupted uploads become **uncertain** and keep
  the full reservation: the write might have succeeded. They are not automatically
  retried, deleted or falsely shown as stored. Operator reconciliation is separate.
- Policy limits cover this feature's allocated objects, not unrelated bucket
  objects, provider fees or data-transfer charges. Retain the database and bucket
  together in backup/restore plans; a database backup alone does not contain files.

## Cost review

The owner reviewed the following documented usage rates before implementation:
storage $0.015/GiB/month, data transfer $0.05/GiB, basic operations
$0.0004/1,000, advanced operations $0.005/1,000. At those rates, 10 GiB stored
costs approximately $0.15/month and 10 GiB transfer approximately $0.50,
plus operations. This is an estimate, **not a billing cap or pricing guarantee**.
Repeated downloads and mirror reads add transfer/operations without increasing
retained bytes. See https://docs.replit.com/billing/object-storage-billing.

## Synthetic verification

```
bash scripts/test-notifications-isolated.sh
npm run check
npm run build
node scripts/check-notifications-ui.cjs
```

Database tests create disposable local PostgreSQL schemas and inject an in-memory
storage adapter and synthetic provider. Provider tests mock both HTTPS and DNS;
no actual messages, attachments, storage objects, provider credentials or send
requests are used. Browser tests serve production-built code against an
in-memory API fixture, checking English/Arabic states, protected download
success/failure, keyboard access, tap targets and phone/tablet/desktop widths.
