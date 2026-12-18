"""OILLOG-only SQLite storage. Preserve legacy payloads without lossy conversion."""
import json
import os
import sqlite3
import tempfile
from pathlib import Path
from contextlib import closing

DB_NAME = "oillog.sqlite3"
MIGRATED_MARKER = ".sqlite-migrated"
DEFAULTS = {"entries.json": [], "activity.json": [], "units.json": {}, "settings.json": {"T": 15000, "R": 500}}
TABLES = {key: key.removesuffix(".json") for key in DEFAULTS}

def active(directory):
    directory=Path(directory)
    exists=(directory/DB_NAME).is_file()
    if not exists and (directory/MIGRATED_MARKER).exists():
        raise RuntimeError("SQLite store is missing after migration; restore required")
    return exists

def connect(path):
    conn = sqlite3.connect(str(path), timeout=15)
    conn.execute("PRAGMA busy_timeout=15000")
    conn.execute("PRAGMA synchronous=FULL")
    return conn

def dump(value):
    return json.dumps(value, ensure_ascii=False, allow_nan=False, separators=(",", ":"))

def legacy_read(directory, name):
    path = Path(directory) / name
    if not path.exists():
        return json.loads(dump(DEFAULTS[name]))
    value = json.loads(path.read_text(encoding="utf-8"))
    if isinstance(DEFAULTS[name], dict) and value == []:
        return json.loads(dump(DEFAULTS[name]))
    if not isinstance(value, type(DEFAULTS[name])):
        raise ValueError("Invalid legacy collection: " + name)
    return value

def schema(conn):
    for table in TABLES.values():
        conn.execute(f"CREATE TABLE IF NOT EXISTS {table} (position INTEGER PRIMARY KEY, key TEXT, equipment TEXT, unit TEXT, date TEXT, timestamp INTEGER, payload TEXT NOT NULL)")
    conn.execute("CREATE INDEX IF NOT EXISTS entries_unit_date ON entries(equipment,unit,date)")
    conn.execute("CREATE INDEX IF NOT EXISTS entries_key ON entries(key)")
    conn.execute("CREATE INDEX IF NOT EXISTS activity_time ON activity(timestamp)")
    conn.execute("CREATE INDEX IF NOT EXISTS activity_unit ON activity(unit)")
    conn.execute("CREATE INDEX IF NOT EXISTS units_key ON units(key)")

def replace(conn, name, data):
    table = TABLES[name]
    if not isinstance(data, type(DEFAULTS[name])):
        raise ValueError("Invalid collection")
    items = enumerate(data.items() if isinstance(data, dict) else ((str(i), row) for i, row in enumerate(data)))
    rows = []
    for pos, (key, value) in items:
        record = value if isinstance(value, dict) else {}
        rows.append((pos, str(record.get("id",key)), str(record.get("type","")), str(record.get("unit","")), str(record.get("date","")), record.get("timestamp",record.get("createdAt",0)), dump(value)))
        if isinstance(data, dict):
            rows[-1] = (pos, str(key), "", "", "", 0, dump(value))
    conn.execute(f"DELETE FROM {table}")
    conn.executemany(f"INSERT INTO {table} VALUES (?,?,?,?,?,?,?)", rows)

def read_conn(conn, name):
    rows = conn.execute(f"SELECT key,payload FROM {TABLES[name]} ORDER BY position").fetchall()
    if isinstance(DEFAULTS[name], dict):
        return {key:json.loads(payload) for key,payload in rows}
    return [json.loads(payload) for _,payload in rows]

def read(directory, name):
    with closing(connect(Path(directory)/DB_NAME)) as conn:
        return read_conn(conn,name)

def write_all(directory, collections):
    with closing(connect(Path(directory)/DB_NAME)) as conn, conn:
        for name,data in collections.items():
            replace(conn,name,data)

def migrate(directory):
    directory=Path(directory)
    target=directory/DB_NAME
    if active(directory):
        with closing(connect(target)) as conn:
            if conn.execute("PRAGMA quick_check").fetchone()[0]!="ok":
                raise ValueError("SQLite integrity check failed")
            for name in DEFAULTS:
                read_conn(conn,name)
            conn.execute("PRAGMA journal_mode=WAL")
        (directory/MIGRATED_MARKER).touch(mode=0o600,exist_ok=True)
        return
    data={name:legacy_read(directory,name) for name in DEFAULTS}
    fd,temp=tempfile.mkstemp(prefix=".oillog-migration-",dir=directory)
    os.close(fd)
    try:
        with closing(connect(temp)) as conn:
            with conn:
                schema(conn)
                for name,value in data.items():
                    replace(conn,name,value)
            if conn.execute("PRAGMA integrity_check").fetchone()[0]!="ok":
                raise ValueError("SQLite integrity check failed")
            if any(read_conn(conn,name)!=value for name,value in data.items()):
                raise ValueError("SQLite reconciliation failed")
        os.replace(temp,target)
        with closing(connect(target)) as conn:
            conn.execute("PRAGMA journal_mode=WAL")
        (directory/MIGRATED_MARKER).touch(mode=0o600,exist_ok=True)
    finally:
        Path(temp).unlink(missing_ok=True)

def snapshot(directory):
    """Use SQLite online backup API, verify the independent copy, export portable JSON."""
    with tempfile.TemporaryDirectory(dir=directory) as folder:
        output=Path(folder)/DB_NAME
        with closing(connect(Path(directory)/DB_NAME)) as live, closing(connect(output)) as copy:
            live.backup(copy)
            if copy.execute("PRAGMA integrity_check").fetchone()[0]!="ok":
                raise ValueError("SQLite backup check failed")
            copy.execute("PRAGMA journal_mode=DELETE")
            payloads={name:dump(read_conn(copy,name)).encode("utf-8") for name in DEFAULTS}
        payloads[DB_NAME]=output.read_bytes()
        return payloads
