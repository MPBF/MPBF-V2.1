---
name: Browser late-response verification
description: Avoid false positives when testing ignored stale fetch replies in Chromium.
---

When testing ignored late responses, wait for browser network completion and a
rendering turn before asserting that current rows, errors or loading survived.

**Why:** finishing a response on the fixture server does not mean the browser
has consumed its JSON or React has handled the promise. Immediate assertions
can pass even if a stale response will overwrite the UI a moment later.

**How to apply:** explicitly hold obsolete requests, resolve them in the desired
order, observe their completion in the browser, then check the current state.
Cover both late success and late error, not just a delayed initial load.

For asynchronously populated native selects, wait for the intended option, not
just the select element, before dispatching a value change.

**Why:** selecting a value before its options arrive silently selects nothing;
waiting for rendering afterward cannot recover that lost selection.

**How to apply:** poll for the desired option, dispatch the change, and allow a
rendering turn before checking dependent fields.
