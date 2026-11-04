# Factory workflow analytics

Uses only the Replit-injected tracker. No script, website ID, external dependency,
analytics credential, identity, or backend transmission is added by the app.
The tracker can be absent or fail without affecting an operation.

## Event contract

| Event | Stages | Aggregate dimensions |
| --- | --- | --- |
| `attendance_correction` | opened, started, result | single/bulk, record count, outcome, error category, duration |
| `warehouse_delivery` | opened, started, result | inventory-line count, outcome, error category, duration |
| `customer_product` | opened, started, result | create/edit, outcome, error category, duration |
| `artwork_colors` | started, result | front/back, detected-color count, outcome, error category, duration |
| `data_import` | preview, repair, started, result | new/rejected/skipped/inserted counts, outcome, error category, duration |
| `monthly_report` | started, result | print/pdf/excel, employee-row count, outcome, error category, duration |

The shared wrapper strips unknown properties and values at runtime, even if a
caller bypasses TypeScript. It permits only fixed enums and non-negative finite
aggregate numbers. Do not add user IDs, names, departments, order numbers, dates
of attendance, filenames, file contents, form values, phone numbers, error
messages, URLs, artwork, extracted color values, or other identifying data.

## Interpreting results

- `succeeded`: the server acknowledged saving, or artwork analysis completed with colors.
- `no_colors`: analysis completed but detected no colors; manual entry remains available.
- `ready`: a report was prepared/handed to the browser, or an import preview was
  validated. This does **not** prove physical printing, downloading to disk, or importing.
- `rejected`: local validation or a 4xx response blocked the operation.
- `not_confirmed`: a connection, server, or unknown error prevented confirmation.
  This is **not** proof that no database commit occurred.
- Local validation failures can occur before the request's started stage.
  Product save attempts include local validation and unequal-side confirmation.
- Import results include partial success: use inserted/rejected counts, not just
  the succeeded outcome. Skipped existing rows are counted at preview time.
- Import repair means revalidation, not guaranteed validity of the edited row.
- Replaced artwork selections and closed forms may have a start without a result.
- Durations are client elapsed milliseconds for preparation/request processing;
  they exclude time spent filling the form and do not measure physical printing.
- Counts reflect observed client attempts/acknowledgements, not a financial or
  inventory ledger. Retries and lost responses can affect them. No historical
  records are backfilled; use the transactional database for authoritative totals.
- Error categories derive only from HTTP status/error type, never message text.
  Current HR APIs preserve status; network errors in delivery transport may be
  categorized unknown because that transport wraps them in a generic error.
- Publishing settings must have analytics enabled and the app must be published
  or republished before these events can be collected.

## Checks

`node --test tests/analytics.test.cjs` verifies allowed fields, privacy filtering,
absent/throwing/rejecting trackers and failure classifications. Browser fixtures
exercise the real HR correction, monthly-report and product-form event hooks with
synthetic data, without touching live business records.
