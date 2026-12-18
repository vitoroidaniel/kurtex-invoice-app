"""
backup.py — Scheduled + on-demand JSON backups for OILLOG.

All OILLOG state lives as JSON files on the Railway volume (entries, units,
activity, settings, and OILLOG authentication state). This module:

  * create_backup()   — zips all data files into a timestamped snapshot
  * list_backups()    — metadata for every stored backup (newest first)
  * restore_backup()  — restores data files from a named snapshot
  * rotate()          — keeps only the most recent MAX_BACKUPS snapshots
  * start_scheduler() — background daemon that auto-backs up every interval

No new dependencies — pure stdlib (zipfile, threading, pathlib).

Env vars:
  BACKUP_DIR            Directory to store backups (default: <OILLOG_DATA_DIR>/backups)
  OILLOG_DATA_DIR       Dir holding entries/units/activity/settings/users_auth (default /app/data)
  MAX_BACKUPS           How many snapshots to keep (default 30)
  BACKUP_INTERVAL_SECONDS  Auto-backup interval in seconds (default 3600 = 1 hour)
  AUTO_BACKUP           Set to "0" to disable the automatic background backups
"""

import json
import business_store
import contextlib
import fcntl
import hashlib
import re
import secrets
from cryptography.fernet import Fernet
import logging
import os
import shutil
import threading
import time
import zipfile
from datetime import datetime, timezone
from pathlib import Path

logger = logging.getLogger(__name__)

# ── Data directories (mirror server.py + storage/user_store.py) ─────────────
OILLOG_DATA_DIR = Path(os.getenv("OILLOG_DATA_DIR", "/app/data"))

# ── Config ──────────────────────────────────────────────────────────────────
BACKUP_DIR = Path(os.getenv("BACKUP_DIR", str(OILLOG_DATA_DIR / "backups")))
BACKUP_DIR.mkdir(parents=True, exist_ok=True)

MAX_BACKUPS = int(os.getenv("MAX_BACKUPS", "30"))
BACKUP_INTERVAL_SECONDS = int(os.getenv("BACKUP_INTERVAL_SECONDS", "3600"))
AUTO_BACKUP = os.getenv("AUTO_BACKUP", "1").lower() not in ("0", "false", "no", "off")

def verify_backup(name):
    if os.path.basename(name)!=name:
        return None
    try:
        with zipfile.ZipFile(BACKUP_DIR/name) as zf:
            if zf.testzip() or "manifest.json" not in zf.namelist():
                return None
            manifest=json.loads(zf.read("manifest.json"))
            files=manifest["files"]
            if set(files)!=set(zf.namelist())-{"manifest.json"} or not set(files)<=ALL_FILES:
                return None
            for fname,meta in files.items():
                data=zf.read(fname)
                if hashlib.sha256(data).hexdigest()!=meta["sha256"] or len(data)!=meta["size"]:
                    return None
                if fname.endswith(".json"):
                    json.loads(data)
            return {"ok":True,"name":name,"files":len(files),"sqlite":business_store.DB_NAME in files}
    except Exception:
        return None

# ── Off-volume offload (S3-compatible: AWS S3, Cloudflare R2, MinIO, …) ─────
BACKUP_OFFLOAD_ENABLED = os.getenv("BACKUP_OFFLOAD_ENABLED", "0").lower() not in ("0", "false", "no", "off")
BACKUP_OFFLOAD_BUCKET = os.getenv("BACKUP_OFFLOAD_BUCKET", "")
BACKUP_OFFLOAD_ENDPOINT = os.getenv("BACKUP_OFFLOAD_ENDPOINT", "")  # e.g. https://<account>.r2.cloudflarestorage.com
BACKUP_OFFLOAD_ACCESS_KEY = os.getenv("BACKUP_OFFLOAD_ACCESS_KEY", "")
BACKUP_OFFLOAD_SECRET_KEY = os.getenv("BACKUP_OFFLOAD_SECRET_KEY", "")
BACKUP_OFFLOAD_REGION = os.getenv("BACKUP_OFFLOAD_REGION", "us-east-1")
BACKUP_ENCRYPTION_KEY = os.getenv("BACKUP_ENCRYPTION_KEY", "")
BACKUP_OFFLOAD_URL_STYLE = os.getenv("BACKUP_OFFLOAD_URL_STYLE", "virtual")
BACKUP_OFFLOAD_AUTO = os.getenv("BACKUP_OFFLOAD_AUTO", "1").lower() not in ("0", "false", "no", "off")

# Never include another project's shared account store.
BUSINESS_FILES = {"entries.json", "activity.json", "units.json", "settings.json"}
SECURITY_FILES = {"users_auth.json", "security_state.json", ".session-key"}
ALL_FILES = BUSINESS_FILES | SECURITY_FILES | {business_store.DB_NAME}

# ── Scheduler state ─────────────────────────────────────────────────────────
_scheduler_thread = None
_scheduler_stop = threading.Event()


def _source_dir(fname: str) -> Path:
    """Which data directory a given file lives in."""
    return OILLOG_DATA_DIR


# ── Core operations ─────────────────────────────────────────────────────────

def list_backups():
    """Return metadata for every stored backup, newest first."""
    backups = []
    for p in sorted(BACKUP_DIR.glob("*.zip"), key=lambda p: p.stat().st_mtime, reverse=True):
        st = p.stat()
        backups.append({
            "name": p.name,
            "size": st.st_size,
            "created_at": datetime.fromtimestamp(st.st_mtime).isoformat(),
        })
    return backups


@contextlib.contextmanager
def snapshot_lock(already_locked=False):
    # Every API request already holds this lock; the scheduler must acquire it
    # while copying a consistent set of OILLOG-only files.
    if already_locked:
        yield
        return
    with open(OILLOG_DATA_DIR / ".security-lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        yield

def create_backup(label=None, already_locked=False):
    """Create a private, verified local snapshot and encrypt any remote copy."""
    ts = datetime.now(timezone.utc).strftime("%Y%m%d_%H%M%S_%f")
    label = re.sub(r"[^a-zA-Z0-9_-]", "_", str(label or ""))[:32]
    name = f"oillog_backup_{ts}" + (f"_{label}" if label else "") + ".zip"
    dest = BACKUP_DIR / name
    tmp = BACKUP_DIR / (name + ".partial")
    backed = []
    try:
        manifest = {"format": 2, "created_at": datetime.now(timezone.utc).isoformat(), "files": {}}
        with snapshot_lock(already_locked):
            sql_payloads=business_store.snapshot(OILLOG_DATA_DIR) if business_store.active(OILLOG_DATA_DIR) else {}
            with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "wb") as raw:
                with zipfile.ZipFile(raw, "w", zipfile.ZIP_DEFLATED) as zf:
                    for fname in sorted(ALL_FILES):
                        if fname in sql_payloads:
                            data=sql_payloads[fname]
                        else:
                            if fname==business_store.DB_NAME:
                                continue
                            src=_source_dir(fname)/fname
                            if not src.exists():
                                continue
                            data=src.read_bytes()
                        if fname.endswith(".json"):
                            json.loads(data)  # Never accept a corrupted JSON snapshot.
                        zf.writestr(fname, data)
                        manifest["files"][fname] = {"sha256": hashlib.sha256(data).hexdigest(), "size": len(data)}
                        backed.append(fname)
                    if not backed:
                        raise ValueError("no OILLOG files")
                    zf.writestr("manifest.json", json.dumps(manifest))
                raw.flush()
                os.fsync(raw.fileno())
        with zipfile.ZipFile(tmp) as zf:
            if zf.testzip() is not None:
                raise ValueError("invalid backup archive")
        os.replace(tmp, dest)
        rotate()
        result = {"name": name, "files": backed, "size": dest.stat().st_size}
        logger.info("OILLOG backup created: %s (%s files)", name, len(backed))
        if BACKUP_OFFLOAD_ENABLED and BACKUP_OFFLOAD_AUTO:
            key = offload_backup(name)
            if key:
                result["offloaded_to"] = key
            else:
                result["offload_error"] = True
        return result
    except Exception as e:
        logger.error("OILLOG backup failed (%s)", type(e).__name__)
        return None
    finally:
        tmp.unlink(missing_ok=True)


def rotate():
    """Keep only the most recent MAX_BACKUPS snapshots; delete the rest."""
    backups = sorted(BACKUP_DIR.glob("*.zip"), key=lambda p: p.stat().st_mtime, reverse=True)
    for old in backups[MAX_BACKUPS:]:
        old.unlink(missing_ok=True)
        logger.info(f"Rotated out old backup: {old.name}")


def restore_backup(name):
    """
    Restore data files from a named backup zip. Only files present in the
    snapshot are overwritten; everything else is left untouched.
    Returns a list of restored filenames on success, None on failure.
    """
    # Only allow a bare filename — never a path traversal.
    safe_name = os.path.basename(name)
    src = BACKUP_DIR / safe_name
    if not src.exists():
        return None

    restored = []
    try:
        # Validate the complete business snapshot before replacing anything.
        with zipfile.ZipFile(src, "r") as zf:
            manifest = json.loads(zf.read("manifest.json")) if "manifest.json" in zf.namelist() else None
            payloads = {}
            for fname in zf.namelist():
                if fname not in BUSINESS_FILES:
                    continue
                data = zf.read(fname)
                value=json.loads(data)
                if not isinstance(value,type(business_store.DEFAULTS[fname])):
                    if value==[] and isinstance(business_store.DEFAULTS[fname],dict):
                        value=business_store.DEFAULTS[fname]
                    else:
                        raise ValueError("invalid business collection")
                if manifest:
                    entry = manifest["files"][fname]
                    if entry["sha256"] != hashlib.sha256(data).hexdigest() or entry["size"] != len(data):
                        raise ValueError("snapshot checksum mismatch")
                payloads[fname] = business_store.dump(value).encode("utf-8")
            if not payloads:
                return None
        from security import private_write
        if "activity.json" in payloads:
            prior=business_store.read(OILLOG_DATA_DIR,"activity.json") if business_store.active(OILLOG_DATA_DIR) else business_store.legacy_read(OILLOG_DATA_DIR,"activity.json")
            restored_activity=json.loads(payloads["activity.json"])
            observed={business_store.dump(row) for row in restored_activity}
            restored_activity.extend(row for row in prior if business_store.dump(row) not in observed)
            payloads["activity.json"]=business_store.dump(restored_activity).encode("utf-8")
        if business_store.active(OILLOG_DATA_DIR):
            business_store.write_all(OILLOG_DATA_DIR,{fname:json.loads(data) for fname,data in payloads.items()})
            restored=list(payloads)
        else:
            for fname,data in payloads.items():
                private_write(_source_dir(fname)/fname,data.decode("utf-8"))
                restored.append(fname)
        logger.info("Restored %s business files from %s", len(restored), safe_name)
        return restored
    except Exception as e:
        logger.error("OILLOG restore failed (%s)", type(e).__name__)
        return None


# ── Off-volume offload ──────────────────────────────────────────────────────

def _s3_client():
    """S3-compatible client: endpoint is a client option, not Config."""
    import boto3
    from botocore.config import Config
    return boto3.client(
        "s3", endpoint_url=BACKUP_OFFLOAD_ENDPOINT or None,
        region_name=BACKUP_OFFLOAD_REGION,
        aws_access_key_id=BACKUP_OFFLOAD_ACCESS_KEY or None,
        aws_secret_access_key=BACKUP_OFFLOAD_SECRET_KEY or None,
        config=Config(retries={"max_attempts": 3}, connect_timeout=10, read_timeout=30,
                      s3={"addressing_style": BACKUP_OFFLOAD_URL_STYLE}),
    )

def offload_backup(name=None):
    """Upload only authenticated-encrypted bytes, verify size + SHA metadata."""
    if not BACKUP_OFFLOAD_ENABLED:
        return None
    if not BACKUP_OFFLOAD_BUCKET or not BACKUP_ENCRYPTION_KEY:
        logger.error("OILLOG backup offload missing bucket or encryption key")
        return None
    try:
        if name:
            src = BACKUP_DIR / os.path.basename(name)
        else:
            backups = sorted(BACKUP_DIR.glob("*.zip"), key=lambda p: p.stat().st_mtime, reverse=True)
            if not backups:
                return None
            src = backups[0]
        raw = src.read_bytes()
        # Legacy backups may contain another project's accounts. Rebuild a
        # fresh OILLOG-only snapshot instead of ever sending those files.
        with zipfile.ZipFile(src) as zf:
            if "manifest.json" not in zf.namelist() or not set(zf.namelist()) <= ALL_FILES | {"manifest.json"}:
                logger.error("OILLOG offload refused non-isolated legacy snapshot")
                return None
        cipher = Fernet(BACKUP_ENCRYPTION_KEY.encode())
        payload = cipher.encrypt(raw)
        if cipher.decrypt(payload) != raw:
            raise ValueError("encryption roundtrip failed")
        sha = hashlib.sha256(payload).hexdigest()
        key = f"oillog-backups/{src.name}.fernet"
        s3 = _s3_client()
        s3.put_object(Bucket=BACKUP_OFFLOAD_BUCKET, Key=key, Body=payload,
                      ContentType="application/octet-stream", Metadata={"sha256": sha})
        meta = s3.head_object(Bucket=BACKUP_OFFLOAD_BUCKET, Key=key)
        if meta["ContentLength"] != len(payload) or meta.get("Metadata", {}).get("sha256") != sha:
            raise ValueError("upload verification failed")
        logger.info("OILLOG encrypted backup verified: %s", key)
        return key
    except Exception as e:
        logger.error("OILLOG backup offload failed (%s)", type(e).__name__)
        return None

# ── Automatic scheduler ─────────────────────────────────────────────────────

def _scheduler_loop(interval):
    # Produce a fresh snapshot shortly after each deploy, then hourly.
    delay = 5
    while not _scheduler_stop.wait(delay):
        delay = interval
        try:
            create_backup(label="auto")
        except Exception as e:
            logger.error(f"Scheduled backup failed: {e}")


def start_scheduler(interval_seconds=None):
    """Start the background auto-backup daemon (idempotent)."""
    global _scheduler_thread
    if not AUTO_BACKUP:
        logger.info("Auto-backup disabled via AUTO_BACKUP=0")
        return
    if _scheduler_thread and _scheduler_thread.is_alive():
        return
    interval = interval_seconds or BACKUP_INTERVAL_SECONDS
    _scheduler_stop.clear()
    _scheduler_thread = threading.Thread(
        target=_scheduler_loop, args=(interval,),
        daemon=True, name="oillog-backup",
    )
    _scheduler_thread.start()
    logger.info(f"Auto-backup scheduler started (every {interval}s)")


def stop_scheduler():
    """Stop the background auto-backup daemon."""
    _scheduler_stop.set()

