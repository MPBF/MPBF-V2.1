# Legacy glob calls on patched upstream

This adapter delegates all filesystem traversal, matching, and ignore handling
to `glob@15.0.20` (patched for GHSA-c6wh-w8c3-cv3g). No glob 7 implementation is
included. The installed legacy consumers use synchronous calls or error-first
callbacks; both are supported, as are modern Promise calls and named exports.

It does not emulate glob 7's event-emitting return value or constructor.
Do not use it for new code; use upstream glob directly. Regression tests cover
the application's archive/spreadsheet consumers and literal brace paths.
