---
name: Notification test environment isolation
description: Inherited project settings can override synthetic webhook credentials in local integration tests.
---

Run notification integration checks with fixture-only provider configuration;
do not assume a disposable database also isolates inherited environment settings.

**Why:** a configured project app secret overrode the synthetic webhook secret,
causing a valid fixture signature to return 403. Removing META_APP_SECRET only
from the child test process allowed the fixture-only checks to pass, without
reading or modifying the workspace secret.

**How to apply:** keep provider secrets out of the test process (for example,
`env -u META_APP_SECRET bash scripts/test-attendance-notifications-isolated.sh`).
Never replace the workspace secret or use its value to sign fixture requests.
