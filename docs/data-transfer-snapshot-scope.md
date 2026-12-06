# Import snapshot scope

## Decision

Import previews read the complete connected component of their mapped tables,
not every exportable business table. Edges are traversed in both directions
until no more tables are added. This includes physical FKs, the existing
logical relationship policy, and explicit validation/derivation dependencies
from the adapters.

This is deliberately table-scoped, not row-scoped. Large genuinely connected
components can still be rejected; no references, conflict checks, or safe limits
are skipped to make them fit. In particular, users can connect many business
tables. Row-level pruning would need separate evidence that incoming references,
new children, logical links, unique keys, derivation inputs, and authorization
changes cannot evade detection.

The guard additionally fingerprints and locks all existing users and roles,
including columns excluded from export. Authorization-only roots do not expand
the snapshot through every account-related table. Direct physical children
outside the exportable catalogue remain fingerprinted and locked for affected
business components. Transfer/backup bookkeeping is excluded as before.

## Lifecycle and safety

- The scoped graph is saved in the server-owned preview.
- Apply rereads exactly that scope, compares graph contents and full-row guards,
  and verifies a durable backup before any business write.
- After acquiring sorted table locks, apply checks the schema and guards again.
  Concurrent child inserts between backup and lock acquisition are rejected.
- Backups retain the original scope, and restore previews reuse it. Full-scope
  documents remain full-scope rather than being silently narrowed. As before,
  a different schema/policy version requires a fresh preview or restore review.
- Dependency policy participates in the schema version, so changing it cannot
  silently reuse a preview made under a different validation scope.
- Limits remain 20,000 rows per table and per snapshot, and 30 MiB per snapshot;
  import-file limits, timeouts, backups, grant confirmation, and locks remain.
- No application database schema changes, indexes, or data migrations are needed.

## Reproducible synthetic verification

Run only against the disposable PostgreSQL fixture described in `replit.md`:

```sh
npx tsx scripts/test-transfer-snapshot-scope.ts
npx tsx scripts/test-transfer-partial-import.ts
npx tsx scripts/test-transfer-array-values.ts
npx tsx scripts/test-data-transfer-json.ts
npx tsc --noEmit
```

The scope suite uses a dedicated temporary schema, synthetic data only, a fixed
localhost connection, and no application credentials. It drops its schema in
`finally`. The 64 checks cover graph closure, cycles/composite descriptors,
physical/logical/derived inputs, internal children, hidden account fields,
role/grant protection, concurrent changes after backup, restore scope, and
unchanged row/byte limits.

One local sample, with the same empty independent target in each case:

| Unrelated rows | Preview | Apply | Saved graph |
| ---: | ---: | ---: | ---: |
| 0 | 94 ms | 41 ms | 18 bytes |
| 20,001 | 83 ms | 32 ms | 18 bytes |

These are illustrative local timings, not a performance guarantee. The important
result is that snapshot size does not grow with the unrelated table. The former
whole-graph snapshot is explicitly tested to fail at 20,001 rows, while scoped
preview and apply succeed. A separate 31 MiB unrelated payload also fails the
whole-graph snapshot but does not block the independent import. Conversely,
connected data exceeding either aggregate budget is still rejected.
