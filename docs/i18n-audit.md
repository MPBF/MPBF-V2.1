# English copy checks

Run `npm run i18n:check`. The command checks all literal English dictionaries in
their actual runtime merge order and scans TypeScript/TSX string literals,
including no-substitution templates. It fails on invalid English dictionary
values, unreviewed overrides, unsupported dictionary statements, missing literal
entries, malformed recognized bilingual forms, changed local wording, and stale
context reviews.

## Global and local copy

- Shared labels and strings passed to `translate` need global dictionary entries.
- A local bilingual tuple, language object or recognized language-selection helper
  already supplies English to its lazy screen. Its Arabic literal is covered only
  at that source occurrence; another untranslated occurrence of the same text
  still fails.
- The local collector checks literal English values and interpolation names.
  Helpers must actually select the English parameter for English. Arbitrary
  functions called `tx` or `label` are not evidence of coverage.
- Both language-object properties must exist. The required production, mixing,
  inventory and receipt-copy sources must remain present and recognizable.

Registered generic wording is compared with local wording. Intentional differences
such as a receipt's **Receiver** versus a quantity's **Received** are retained in
`scripts/i18n-local-reviews.json`, with exact Arabic, local English, dictionary
English, files and a reason. These are checked comparisons, not ignored keys:
changed values, moved files and unused reviews fail. The ledger is audit-only;
it is never imported into the application. Legacy contextual dictionary keys are
also stale-checked.

The only non-display literals exempted by the scanner are the existing page
metadata and digit-normalization alphabets/separators at their normalization
operations. Arbitrary Arabic strings are not exempted by file or folder.

## Runtime and verification

Literal colons are not namespace separators. Missing or invalid Arabic templates
in English display a neutral **Translation unavailable** indicator; unknown Arabic
API errors display an English error. This runtime protection does not make a
missing literal pass the audit. Inspect templates before interpolation: an Arabic
employee or shift name inside a valid English message must not erase that message,
especially a destructive-action confirmation.

The static check is not a complete proof of rendered output. JSX text nodes,
interpolated template expressions, computed copy, API data and runtime helper
usage require separate rendering tests. Do not interpret a successful literal
audit as complete dynamic UI coverage.

Verification commands:

```sh
npm run i18n:check
node --test tests/i18n-local-copy.test.mjs tests/initial-load-budget.test.cjs tests/i18next-security.test.cjs
npx jest --runInBand --roots tests --runTestsByPath tests/i18n.test.ts tests/i18n-dictionary-audit.test.ts
npm run check
npm run build
node scripts/check-initial-load-budget.cjs
node scripts/check-deferred-loading.cjs
```

The browser check serves the actual production chunks with synthetic API data,
checks Arabic and English screens, local receipt/mixing copy, error states, login
network assets and print output. It does not write business data. Keep the load
limits unchanged; never populate the initial resource with a large local-copy
mirror just to improve an audit count.

For isolated test roots, the coverage CLI accepts an optional JSON override-review
file as its first argument; normal application checks use the committed reviews.
