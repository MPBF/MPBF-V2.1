"""Used by scripts/test-erp-sync-isolated.ts: runs the real client with synthetic rows against a local test server."""
import datetime, json, sys, tempfile, urllib.request, urllib.error
from decimal import Decimal
import mpbf_sync as sync

url, key = sys.argv[1], sys.argv[2]

def transport(method, path, body=None):
    request = urllib.request.Request(url + "/api/integration/v1/erp-sync" + path, method=method,
        data=None if body is None else json.dumps(body).encode(),
        headers={"Authorization": "Bearer " + key, "Content-Type": "application/json", "X-Forwarded-Proto": "https"})
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return response.status, dict(response.headers), json.loads(response.read())
    except urllib.error.HTTPError as error:
        return error.code, dict(error.headers), json.loads(error.read() or b"{}")

lost = {"commit": True}
def lossy(method, path, body=None):
    result = transport(method, path, body)
    if path.endswith("/commit") and lost.pop("commit", False):
        raise OSError("response lost after the server committed")
    return result

def movement(n, debit="10.5"):
    row = {source: None for source, _, _ in sync.MOVEMENT_COLUMNS}
    row.update({"SourceDatabase": "Synthetic2026", "EntryItemGuid": "00000000-0000-0000-0000-%012d" % n, "AccountKey": 1,
                "TransactionDate": datetime.date(2020, 1, 1), "AccountName": "حساب تجريبي", "رقم السند": "1", "Year-DocNo": "2026-1",
                "Debit": Decimal(debit), "Credit": Decimal(0), "NetMovement": Decimal(debit), "IsOpeningBalance": 0})
    return row

class Source:
    def __init__(self):
        self.m = [movement(n) for n in range(1, 8)]
        self.a = [{"AccountKey": 1, "AccountName": "حساب تجريبي", "CanonicalGUID": None, "IsActive": 1,
                   "CreatedAt": datetime.datetime(2020, 1, 1, 8), "UpdatedAt": None}]
    def movements(self): return iter(self.m)
    def accounts(self): return iter(self.a)

source, state = Source(), sync.State(tempfile.mkdtemp(), url)
def run(**options):
    api = sync.Api(options.pop("transport", transport), sleep=lambda _: None)
    return sync.run_sync(source, api, state, batch_size=3, **options)
def expect(result, **counts):
    for name, value in counts.items():
        assert result["movements"][name] == value, (name, result)

expect(run(dry_run=True), inserted=7)
assert state.load() is None and transport("GET", "/status")[2]["movements"] == 0, "a dry run must not apply"
expect(run(transport=lossy), inserted=7)                       # first full run, commit response lost and retried
assert run() == {"status": "unchanged"}
source.m[0] = movement(1, "99"); source.m.pop(); source.m.append(movement(8))
expect(run(), inserted=1, updated=1, unchanged=0, missing=1)     # late edit of an old date, one new, one gone
source.m.append(movement(7))
expect(run(), inserted=0, unchanged=1, restored=1)
expect(run(full=True), inserted=0, updated=0, unchanged=8, missing=0)
source.m.pop(2)
expect(run(full=True), unchanged=7, missing=1)
assert transport("GET", "/status")[2] == {**transport("GET", "/status")[2], "movements": 8, "missing_movements": 1}

source.m.append(movement(2))                                    # repeated key: stopped before sending
try: run(); raise AssertionError("duplicate accepted")
except sync.SyncError as error: assert error.code == "bad_source_keys"
source.m.pop()
saved = source.m
source.m = []                                                   # an empty source never wipes anything
try: run(full=True); raise AssertionError("empty accepted")
except sync.SyncError as error: assert error.code == "empty_source"
source.m = saved
source.m[0] = movement(1, "1"); source.m[0]["TaxNumber"] = "x" * 500; source.m[1] = dict(source.m[1], Debit=Decimal("55"))
before = state.load()
try: run(); raise AssertionError("invalid row accepted")
except sync.SyncError as error: assert error.code == "rows_rejected"
assert state.load() == before, "checkpoint moved after a failed run"
try: sync.https_transport("http://example.test", "k"); raise AssertionError("plain http accepted")
except sync.SyncError: pass
print("client end-to-end: OK")
