#!/usr/bin/env python3
"""MPBF ERP sync: reads two SQL Server objects with SELECT only and sends them to MPBF over HTTPS.

Commands:  check    read the source and report problems; nothing is sent
           preview  dry run: the server counts what would change, reporting tables stay untouched
           sync     send changes (the first run, and one every few days, are full reconciliations)
"""
import argparse
import datetime
import decimal
import hashlib
import json
import logging
import logging.handlers
import os
import random
import sys
import time
import uuid
import urllib.error
import urllib.request
from pathlib import Path

VIEW = "dbo.vw_AllAccountsStatement_Unified"
# (source column, API field, type)
MOVEMENT_COLUMNS = [
    ("SourceDatabase", "source_database", "text"), ("EntryItemGuid", "entry_item_guid", "guid"),
    ("AccountKey", "account_key", "int"), ("DataYear", "data_year", "int"),
    ("TransactionDate", "transaction_date", "date"), ("AccountName", "account_name", "text"),
    ("OriginalAccountName", "original_account_name", "text"), ("TaxNumber", "tax_number", "text"),
    ("TransactionType", "transaction_type", "text"), ("رقم السند", "voucher_no", "text"),
    ("Description", "description", "text"), ("Debit", "debit", "money"), ("Credit", "credit", "money"),
    ("NetMovement", "net_movement", "money"), ("IsOpeningBalance", "is_opening_balance", "bool"),
    ("ParentAccountGuid", "parent_account_guid", "guid"), ("ParentAccountKey", "parent_account_key", "int"),
    ("ParentAccountName", "parent_account_name", "text"), ("OppositeAccountName", "opposite_account_name", "text"),
    ("Year-DocNo", "year_doc_no", "text"),
]
ACCOUNT_COLUMNS = [
    ("AccountKey", "account_key", "int"), ("AccountName", "account_name", "text"),
    ("CanonicalGUID", "canonical_guid", "guid"), ("IsActive", "is_active", "bool"),
    ("CreatedAt", "source_created_at", "datetime"), ("UpdatedAt", "source_updated_at", "datetime"),
]
BATCH_BYTES = 1_500_000
MISSING_LIMIT = 5000
log = logging.getLogger("mpbf-sync")


class SyncError(Exception):
    def __init__(self, message, code=None):
        super().__init__(message)
        self.code = code


# ---------------------------------------------------------------- values

def convert(value, kind):
    """Database value -> the exact JSON value the API expects."""
    if value is None:
        return None
    if kind == "text":
        return str(value).replace("\x00", "")
    if kind == "guid":
        return str(value).strip("{}").lower()
    if kind == "int":
        return int(value)
    if kind == "bool":
        return bool(int(value))
    if kind == "money":
        number = decimal.Decimal(str(value)).quantize(decimal.Decimal("0.0001"), rounding=decimal.ROUND_HALF_UP)
        return format(abs(number) if number == 0 else number, "f")
    if kind == "date":
        return value.strftime("%Y-%m-%d") if hasattr(value, "strftime") else str(value)[:10]
    if kind == "datetime":
        if hasattr(value, "strftime"):
            return value.strftime("%Y-%m-%dT%H:%M:%S") if isinstance(value, datetime.datetime) else value.strftime("%Y-%m-%dT00:00:00")
        return str(value).replace(" ", "T")[:26]
    raise ValueError(kind)


def to_record(row, columns):
    return {field: convert(row[source], kind) for source, field, kind in columns}


def fingerprint(record):
    return hashlib.sha256(json.dumps(record, sort_keys=True, ensure_ascii=False).encode("utf-8")).hexdigest()


def movement_key(record):
    return json.dumps([record["source_database"], record["entry_item_guid"]], ensure_ascii=False)


def account_key(record):
    return str(record["account_key"])


def index(records, key, label):
    """key -> (hash, record). A missing or repeated key stops the run before anything is sent."""
    result, empty, repeated = {}, 0, 0
    for record in records:
        if record.get("account_key") is None if label == "accounts" else not (record["source_database"] and record["entry_item_guid"]):
            empty += 1
            continue
        name = key(record)
        if name in result:
            repeated += 1
        result[name] = (fingerprint(record), record)
    if empty or repeated:
        raise SyncError(f"{label}: {empty} rows without a key and {repeated} repeated keys. Fix the source view; nothing was sent.", "bad_source_keys")
    return result


# ---------------------------------------------------------------- SQL Server (read only)

class SqlSource:
    def __init__(self, env=os.environ):
        import pyodbc  # imported here so the tests run without SQL Server drivers
        server = env.get("MPBF_SQL_SERVER", r"MPBF-WS\MPBF")
        database = env.get("MPBF_SQL_DATABASE", "AllYearsData")
        driver = env.get("MPBF_SQL_DRIVER", "ODBC Driver 17 for SQL Server")

        def quoted(value):
            return "{" + value.replace("}", "}}") + "}"

        parts = [f"DRIVER={quoted(driver)}", f"SERVER={quoted(server)}", f"DATABASE={quoted(database)}", "ApplicationIntent=ReadOnly",
                 f"TrustServerCertificate={'yes' if env.get('MPBF_SQL_TRUST_CERT') == 'yes' else 'no'}",
                 f"Encrypt={env.get('MPBF_SQL_ENCRYPT', 'yes')}"]
        if env.get("MPBF_SQL_USER"):
            parts += [f"UID={quoted(env['MPBF_SQL_USER'])}", f"PWD={quoted(env.get('MPBF_SQL_PASSWORD', ''))}"]
        else:
            parts.append("Trusted_Connection=yes")
        try:
            self.connection = pyodbc.connect(";".join(parts), timeout=30, autocommit=True)
        except pyodbc.Error as error:
            # The driver message can repeat the connection string; keep only the SQLSTATE.
            raise SyncError(f"Cannot connect to SQL Server (SQLSTATE {error.args[0] if error.args else '?'}).", "sql_connect") from None

    def _select(self, sql):
        cursor = self.connection.cursor()
        cursor.execute(sql)
        names = [column[0] for column in cursor.description]
        while True:
            rows = cursor.fetchmany(2000)
            if not rows:
                return
            for row in rows:
                yield dict(zip(names, row))

    def assert_read_only(self):
        """Refuses a login that could change the source."""
        checks = ["IS_SRVROLEMEMBER('sysadmin')", "IS_MEMBER('db_owner')", "IS_MEMBER('db_datawriter')", "IS_MEMBER('db_ddladmin')"]
        for target in (VIEW, "dbo.DimAccount"):
            checks += [f"HAS_PERMS_BY_NAME('{target}','OBJECT','{right}')" for right in ("INSERT", "UPDATE", "DELETE", "ALTER")]
        row = next(self._select("SELECT " + ", ".join(f"{check} AS c{i}" for i, check in enumerate(checks))))
        if any(value == 1 for value in row.values()):
            raise SyncError("This SQL login can write to the source. Use a SELECT-only login (see README).", "login_not_read_only")

    def movements(self):
        columns = ", ".join(f"[{source}]" for source, _, _ in MOVEMENT_COLUMNS)
        try:
            yield from self._select(f"SELECT {columns} FROM {VIEW}")
        except SyncError:
            raise
        except Exception as error:
            raise SyncError(f"Cannot read {VIEW} (SQLSTATE {error.args[0] if error.args else '?'}). Does it expose EntryItemGuid? See README.", "sql_read") from None

    def accounts(self):
        columns = ", ".join(f"[{source}]" for source, _, _ in ACCOUNT_COLUMNS)
        yield from self._select(f"SELECT {columns} FROM dbo.DimAccount")


# ---------------------------------------------------------------- HTTPS

class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):  # never forward the key elsewhere
        return None


def https_transport(base_url, api_key):
    if not base_url.lower().startswith("https://"):
        raise SyncError("MPBF_API_URL must start with https://", "config")
    opener = urllib.request.build_opener(NoRedirect)

    def send(method, path, body=None):
        request = urllib.request.Request(base_url.rstrip("/") + "/api/integration/v1/erp-sync" + path, method=method,
                                         data=None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8"),
                                         headers={"Authorization": f"Bearer {api_key}", "Content-Type": "application/json"})
        try:
            with opener.open(request, timeout=120) as response:
                return response.status, dict(response.headers), json.loads(response.read() or b"{}")
        except urllib.error.HTTPError as error:
            try:
                payload = json.loads(error.read() or b"{}")
            except ValueError:
                payload = {}
            return error.code, dict(error.headers), payload

    return send


class Api:
    """Retries network errors, 429 and 5xx. Safe because every call is idempotent on the server."""

    def __init__(self, transport, attempts=6, sleep=time.sleep):
        self.transport, self.attempts, self.sleep = transport, attempts, sleep

    def call(self, method, path, body=None):
        for attempt in range(1, self.attempts + 1):
            try:
                status, headers, payload = self.transport(method, path, body)
            except (OSError, ValueError) as error:
                status, headers, payload = 0, {}, {"code": type(error).__name__}
            if 200 <= status < 300:
                return payload
            code = payload.get("code") if isinstance(payload, dict) else None
            retryable = status in (0, 429) or (status >= 500 and code not in ("sync_disabled", "schema_missing"))
            if not retryable or attempt == self.attempts:
                raise SyncError(f"API {method} {path} failed: HTTP {status} {code or ''}".strip(), code)
            wait = min(60, 2 ** attempt) + random.random()
            retry_after = {k.lower(): v for k, v in headers.items()}.get("retry-after", "")
            if retry_after.isdigit():
                wait = max(wait, min(300, int(retry_after)))
            log.warning("HTTP %s, attempt %s of %s, waiting %.0f s", status, attempt, self.attempts, wait)
            self.sleep(wait)


def batches(records, size):
    batch, length = [], 0
    for record in records:
        weight = len(json.dumps(record, ensure_ascii=False).encode("utf-8"))
        if batch and (len(batch) >= size or length + weight > BATCH_BYTES):
            yield batch
            batch, length = [], 0
        batch.append(record)
        length += weight
    if batch:
        yield batch


# ---------------------------------------------------------------- checkpoint

class State:
    """Hashes of what the server has committed. Written atomically, only after a successful commit."""

    def __init__(self, directory, api_url):
        self.directory = Path(directory)
        self.directory.mkdir(parents=True, exist_ok=True)
        self.path, self.api_url = self.directory / "checkpoint.json", api_url

    def load(self):
        try:
            data = json.loads(self.path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            return None
        return data if data.get("api_url") == self.api_url else None

    def save(self, data):
        temporary = self.path.with_suffix(".tmp")
        temporary.write_text(json.dumps({**data, "api_url": self.api_url}, ensure_ascii=False), encoding="utf-8")
        os.replace(temporary, self.path)


class Lock:
    """One run at a time; the operating system releases it even if the process dies."""

    def __init__(self, directory):
        self.path = Path(directory) / "sync.lock"

    def __enter__(self):
        self.handle = open(self.path, "a+")
        try:
            if os.name == "nt":
                import msvcrt
                self.handle.seek(0)
                msvcrt.locking(self.handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(self.handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            self.handle.close()
            raise SyncError("Another sync is already running.", "locked") from None
        return self

    def __exit__(self, *exc):
        self.handle.close()


# ---------------------------------------------------------------- the run

def total(records, side):
    value = sum((decimal.Decimal(r[side] or "0") for r in records), decimal.Decimal(0))
    return format(value.quantize(decimal.Decimal("0.0001")), "f")

def run_sync(source, api, state, dry_run=False, full=False, batch_size=500, full_every_days=7, now=time.time):
    movements = index((to_record(row, MOVEMENT_COLUMNS) for row in source.movements()), movement_key, "movements")
    accounts = index((to_record(row, ACCOUNT_COLUMNS) for row in source.accounts()), account_key, "accounts")
    server = api.call("GET", "/status")
    checkpoint = state.load()

    reason = None
    if full:
        reason = "requested"
    elif not checkpoint:
        reason = "first run"
    elif checkpoint.get("last_run_id") != server.get("last_committed_run_id"):
        reason = "server state changed"
    elif now() - checkpoint.get("last_full_at", 0) >= full_every_days * 86400:
        reason = "periodic reconciliation"

    send_movements = [r for _, r in movements.values()]
    send_accounts = [r for _, r in accounts.values()]
    missing_movements, missing_accounts = [], []
    if not reason:
        # Every row is read and compared by hash, so late edits of any date are caught.
        old_movements, old_accounts = checkpoint["movements"], checkpoint["accounts"]
        send_movements = [r for key, (digest, r) in movements.items() if old_movements.get(key) != digest]
        send_accounts = [r for key, (digest, r) in accounts.items() if old_accounts.get(key) != digest]
        missing_movements = [dict(zip(("source_database", "entry_item_guid"), json.loads(k))) for k in old_movements if k not in movements]
        missing_accounts = [int(k) for k in old_accounts if k not in accounts]
        if len(missing_movements) > MISSING_LIMIT or len(missing_accounts) > MISSING_LIMIT:
            reason = "many rows disappeared"
            send_movements, send_accounts = [r for _, r in movements.values()], [r for _, r in accounts.values()]
            missing_movements, missing_accounts = [], []
        elif not (send_movements or send_accounts or missing_movements or missing_accounts):
            log.info("No changes: %s movements and %s accounts are up to date.", len(movements), len(accounts))
            return {"status": "unchanged"}

    mode = "full" if reason else "incremental"
    run_id = str(uuid.uuid4())
    log.info("%s%s run %s%s: %s movements and %s accounts to send", "Dry " if dry_run else "", mode, run_id,
             f" ({reason})" if reason else "", len(send_movements), len(send_accounts))
    api.call("POST", "/runs", {"run_id": run_id, "mode": mode, "dry_run": dry_run,
                               "base_run_id": None if reason else checkpoint["last_run_id"]})
    rejected = 0
    for kind, records in (("accounts", send_accounts), ("movements", send_movements)):
        for seq, rows in enumerate(batches(records, batch_size), 1):
            rejected += api.call("POST", f"/runs/{run_id}/batches", {"kind": kind, "seq": seq, "rows": rows})["rejected"]
    result = api.call("POST", f"/runs/{run_id}/commit", {
        "expected_movements": len(send_movements), "expected_accounts": len(send_accounts),
        "control_totals": {side: total(send_movements, side) for side in ("debit", "credit")},
        "missing_movements": missing_movements, "missing_accounts": missing_accounts})

    if result["status"] != "committed":
        for error in api.call("GET", f"/runs/{run_id}/errors")["rows"][:20]:
            log.error("Rejected %s %s: %s %s", error["kind"], error["row_ref"], error["code"], error["field"] or "")
        raise SyncError(f"Run failed ({result.get('reason')}), {rejected} rows rejected. Nothing was applied.", result.get("reason"))
    log.info("Result: movements %s, accounts %s", result["movements"], result["accounts"])
    if not dry_run:
        state.save({"last_run_id": run_id, "last_full_at": now() if reason else checkpoint["last_full_at"],
                    "movements": {k: d for k, (d, _) in movements.items()}, "accounts": {k: d for k, (d, _) in accounts.items()}})
    return result


def configure_log(directory):
    log.setLevel(logging.INFO)
    for handler in (logging.StreamHandler(),
                    logging.handlers.RotatingFileHandler(Path(directory) / "sync.log", maxBytes=2_000_000, backupCount=5, encoding="utf-8")):
        handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(message)s"))
        log.addHandler(handler)


def main(argv=None, env=os.environ):
    parser = argparse.ArgumentParser(description="MPBF ERP sync (SELECT only)")
    parser.add_argument("command", choices=["check", "preview", "sync"])
    parser.add_argument("--full", action="store_true", help="send everything and flag rows the source no longer has")
    arguments = parser.parse_args(argv)
    directory = Path(env.get("MPBF_SYNC_STATE_DIR") or Path(env.get("LOCALAPPDATA") or Path.home()) / "MPBF-Sync")
    directory.mkdir(parents=True, exist_ok=True)
    configure_log(directory)
    try:
        api_url, api_key = env.get("MPBF_API_URL", ""), env.get("MPBF_SYNC_API_KEY", "")
        if arguments.command != "check" and not (api_url and api_key):
            raise SyncError("Set MPBF_API_URL and MPBF_SYNC_API_KEY.", "config")
        api = None if arguments.command == "check" else Api(https_transport(api_url, api_key))
        with Lock(directory):
            source = SqlSource(env)
            source.assert_read_only()
            if arguments.command == "check":
                movements = index((to_record(r, MOVEMENT_COLUMNS) for r in source.movements()), movement_key, "movements")
                accounts = index((to_record(r, ACCOUNT_COLUMNS) for r in source.accounts()), account_key, "accounts")
                log.info("Source is ready: %s movements, %s accounts, keys are unique. Nothing was sent.", len(movements), len(accounts))
                return 0
            run_sync(source, api, State(directory, api_url), dry_run=arguments.command == "preview", full=arguments.full,
                     batch_size=max(1, min(500, int(env.get("MPBF_SYNC_BATCH_SIZE", "500")))),
                     full_every_days=max(1, int(env.get("MPBF_SYNC_FULL_EVERY_DAYS", "7"))))
        return 0
    except SyncError as error:
        log.error("%s", error)
        return 1
    except Exception as error:  # never write row values or credentials to the log
        log.error("Unexpected %s", type(error).__name__)
        return 2


if __name__ == "__main__":
    sys.exit(main())
