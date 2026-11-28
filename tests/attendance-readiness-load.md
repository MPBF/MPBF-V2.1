# Concurrent attendance readiness budget

Run `npm run test:attendance-readiness:load`.

The runner starts a fresh PostgreSQL cluster under `/tmp/notifications-test-*`,
with Unix sockets only, then stops and removes it on exit. It never uses an
application database URL. Without the runner's disposable socket, integration
tests are skipped; a skipped test is not a passing load check.

## Workload and pass criteria

- Exercise the real Express router at
  `/api/notifications/attendance/readiness`, not a mocked readiness function.
- Use 5,000 synthetic employees, 10,000 assignments, 20,000 attendance sessions,
  and 30,000 unrelated batches/messages. Use existing migrations only; add no
  indexes and make no production database changes.
- Run two bursts of 20 simultaneous HTTP requests, first with `limit=1`, then
  with `limit=25`. Readers have distinct synthetic identities and `view_alerts`.
  Requests use different offsets near the middle of the employee list.
- Share five real PostgreSQL connections (smaller than the application's default
  ten), warmed before timing. Every SQL read must acquire and release through
  this pool. Require an observed non-empty pool queue, not just concurrency
  claimed by the test.
- Measure each request from client dispatch through complete response-body
  receipt, including connection-pool waiting, SQL, assembly and serialization.
  **Every request must finish below 3,000 ms; nearest-rank p95 below 2,500 ms.**
  These fixed local regression budgets allow substantially more headroom than
  the existing 1,500 ms single-page budget without tolerating multi-second
  queue stalls. They are not a production SLA or a throughput capacity claim.
- All 40 responses must be HTTP 200, `Cache-Control: no-store`, total 5,000,
  with the requested number of distinct employees and 12 event rows each.
- Each burst must perform exactly 200 SELECTs (ten per request), never exceed
  five pool connections, and leave no queued acquisitions.
- Report peak queued acquisitions, maximum acquisition duration, p95 and maximum
  HTTP duration separately for both page sizes.

## Side-effect checks

The router receives an instrumented SELECT-only database adapter backed by
connections with PostgreSQL `default_transaction_read_only=on` (verified on all
five connections). Opening an explicit transaction is rejected. Fingerprints
of every table's complete rows and sequence positions are identical before and
after both bursts, detecting updates as well as insertions/deletions.

An injected WhatsApp provider rejects and records every attempted call; global
`fetch` is also blocked and asserted unused. Test HTTP traffic uses `node:http`
against a loopback-only test listener, not that blocked provider transport.
No scheduler or delivery worker is started.

## Scope and limitations

This checks server-side reader contention with a real local PostgreSQL pool.
The existing serial-equivalence tests remain responsible for detailed row and
reason semantics. This test does not exercise browser filters, remote database
latency, concurrent attendance edits, preview/send consistency, mixed writer
traffic or sustained production capacity.
