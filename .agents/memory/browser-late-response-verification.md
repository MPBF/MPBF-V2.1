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
