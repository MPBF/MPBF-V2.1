# Attendance readiness browser regression

Run from the project root:

```sh
npm run test:attendance-readiness:browser
```

Requires the installed npm dependencies, PostgreSQL `initdb`/`pg_ctl`, and Chromium
(`chromium` on PATH, or `CHROMIUM_PATH`). No Playwright package or live account is
required. `PG_BIN` can point to the PostgreSQL binary directory.

The command builds the real application, starts PostgreSQL on a disposable local
Unix socket (no TCP listener), and runs Chromium against a separate ephemeral
HTTP server serving `dist/public`. Cleanup stops PostgreSQL and removes its data;
each browser has a fresh profile and cleanup also runs after failed assertions.
The browser driver uses the existing `ws` dependency and Chrome DevTools Protocol.

## Isolation and authentication

- No development/production application server, notification scheduler, delivery
  worker or provider client is started. No environment database URL or provider
  credentials are used. The database module is replaced before importing auth;
  an invalid socket is rejected. Without the wrapper's disposable socket the
  suite is skipped, so ordinary `npm test` never connects to a database for it.
- Synthetic users log in through the actual built login form with passwords
  checked by the real `authenticate`/bcrypt implementation. The fixture login
  establishes an Express session using the same session-user-ID flow as the app.
  Reload verifies the cookie through the real `populateUser`/`resolveUser`.
  Neither `/me` nor the browser's auth state is mocked, and no test-only auth
  headers, injected cookies, or production authentication bypass are added.
- The fixture login route is intentionally minimal, **not** a test of the full
  production login route's throttling or session configuration. Business read
  endpoints serve synthetic fixtures behind the real permission middleware;
  this suite does not substitute for the existing notification API tests.
- The authorized role has only `view_alerts`; the other roles have only
  `view_notifications` or `view_user_dashboard`. Rejected passwords, hidden
  attendance tabs, blocked page access and direct API `403` are checked.
- Every domain mutation and unlisted API path is rejected and fails the suite.
  Only synthetic password login may POST. All external browser requests are
  blocked before leaving Chromium; no real Meta/WhatsApp sending is possible.
  Employee fixture data and the disposable auth tables must remain unchanged.

## Coverage

The full authorized interaction sequence runs in English and Arabic at both
desktop (1365×900) and phone (390×844) sizes:

- Initial localized loading, disabled refresh, 25/25/2 employee pagination and
  first/last-page button boundaries.
- Date/search changes reset pagination; query parameters include the correct
  date, search, offset and limit. Arabic and URL-sensitive characters round-trip.
- Empty search results, cleared dates without a request, and refresh preserving
  filters while displaying newly returned data.
- Held replies deterministically exercise an obsolete success during newer
  loading, an obsolete success after newer success, an obsolete error after a
  date change, and a reply after leaving the attendance tab.
- Browser network completion and rendering turns are awaited before asserting
  that a late reply did not change results, errors or loading.
- Current `500`/`403` replies clear stale rows, show localized errors and recover
  via refresh. English readiness content cannot contain Arabic fallbacks.
- Phone controls remain reachable with real pointer input, the page does not
  overflow horizontally, and the table can scroll within its container.
- Native date values are changed with their standard input/change events;
  search, login and buttons use Chromium input events, not component state.

The existing `tests/attendance-readiness-ui.test.ts` remains complementary
coverage of all reason labels and message states.
