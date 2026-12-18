"""
backup.py — Scheduled + on-demand JSON backups for OILLOG.

All OILLOG state lives as JSON files on the Railway volume (entries, units,
activity, settings, plus the shared users.json auth store). This module:

  * create_backup()   — zips all data files into a timestamped snapshot
  * list_backups()    — metadata for every stored backup (newest first)
  * restore_backup()  — restores data files from a named snapshot
  * rotate()          — keeps only the most recent MAX_BACKUPS snapshots
  * start_scheduler() — background daemon that auto-backs up every interval

No new dependencies — pure stdlib (zipfile, threading, pathlib).

Env vars:
  BACKUP_DIR            Directory to store backups (default: <OILLOG_DATA_DIR>/backups)
  OILLOG_DATA_DIR       Dir holding entries/units/activity/settings/users_auth (default /app/data)
  DATA_DIR              Dir holding the shared users.json auth store (default /app/data)
  MAX_BACKUPS           How many snapshots to keep (default 30)
  BACKUP_INTERVAL_SECONDS  Auto-backup interval in seconds (default 3600 = 1 hour)
  AUTO_BACKUP           Set to "0" to disable the automatic background backups
"""

import json
import logging
import os
import shutil
import threading
import time
import zipfile
from datetime import datetime
from pathlib import Path

logger = logging.getLogger(__name__)

# ── Data directories (mirror server.py + storage/user_store.py) ─────────────
OILLOG_DATA_DIR = Path(os.getenv("OILLOG_DATA_DIR", "/app/data"))
USER_DATA_DIR = Path(os.getenv("DATA_DIR", "/app/data"))

# ── Config ──────────────────────────────────────────────────────────────────
BACKUP_DIR = Path(os.getenv("BACKUP_DIR", str(OILLOG_DATA_DIR / "backups")))
BACKUP_DIR.mkdir(parents=True, exist_ok=True)

MAX_BACKUPS = int(os.getenv("MAX_BACKUPS", "30"))
BACKUP_INTERVAL_SECONDS = int(os.getenv("BACKUP_INTERVAL_SECONDS", "3600"))
AUTO_BACKUP = os.getenv("AUTO_BACKUP", "1").lower() not in ("0", "false", "no", "off")

# ── Off-volume offload (S3-compatible: AWS S3, Cloudflare R2, MinIO, …) ─────
BACKUP_OFFLOAD_ENABLED = os.getenv("BACKUP_OFFLOAD_ENABLED", "0").lower() not in ("0", "false", "no", "off")
BACKUP_OFFLOAD_BUCKET = os.getenv("BACKUP_OFFLOAD_BUCKET", "")
BACKUP_OFFLOAD_ENDPOINT = os.getenv("BACKUP_OFFLOAD_ENDPOINT", "")  # e.g. https://<account>.r2.cloudflarestorage.com
BACKUP_OFFLOAD_ACCESS_KEY = os.getenv("BACKUP_OFFLOAD_ACCESS_KEY", "")
BACKUP_OFFLOAD_SECRET_KEY = os.getenv("BACKUP_OFFLOAD_SECRET_KEY", "")
BACKUP_OFFLOAD_REGION = os.getenv("BACKUP_OFFLOAD_REGION", "us-east-1")
BACKUP_OFFLOAD_AUTO = os.getenv("BACKUP_OFFLOAD_AUTO", "1").lower() not in ("0", "false", "no", "off")

# Files owned by this app (OILLOG_DATA_DIR)
OILLOG_FILES = ["entries.json", "activity.json", "units.json", "settings.json", "users_auth.json"]
# Shared with the Kurtex Alert Bot (DATA_DIR / users.json)
USER_FILES = ["users.json"]

ALL_FILES = set(OILLOG_FILES) | set(USER_FILES)

# ── Scheduler state ─────────────────────────────────────────────────────────
_scheduler_thread = None
_scheduler_stop = threading.Event()


def _source_dir(fname: str) -> Path:
    """Which data directory a given file lives in."""
    return USER_DATA_DIR if fname in USER_FILES else OILLOG_DATA_DIR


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


def create_backup(label=None):
    """
    Create a timestamped zip snapshot of every data file that exists.
    Returns a dict {name, path, files, size} on success, None on failure.
    """
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    name = f"oillog_backup_{ts}" + (f"_{label}" if label else "") + ".zip"
    dest = BACKUP_DIR / name
    backed = []

    try:
        with zipfile.ZipFile(dest, "w", zipfile.ZIP_DEFLATED) as zf:
            for fname in sorted(ALL_FILES):
                src = _source_dir(fname) / fname
                if not src.exists():
                    continue
                # Write each file's bytes directly (avoids zip path-traversal issues).
                zf.writestr(fname, src.read_bytes())
                backed.append(fname)

        rotate()
        size = dest.stat().st_size
        logger.info(f"Backup created: {name} ({len(backed)} files, {size} bytes)")

        result = {"name": name, "path": str(dest), "files": backed, "size": size}

        # Offload to off-volume storage if auto-offload is enabled.
        if BACKUP_OFFLOAD_AUTO:
            try:
                key = offload_backup(name)
                if key:
                    result["offloaded_to"] = key
            except Exception as e:
                # Offload must never fail the backup itself.
                logger.error(f"Auto-offload failed after backup {name}: {e}")

        return result

    except Exception as e:
        logger.error(f"Backup failed: {e}")
        dest.unlink(missing_ok=True)
        return None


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
        with zipfile.ZipFile(src, "r") as zf:
            for fname in zf.namelist():
                if fname in ("users_auth.json", "users.json") or fname not in ALL_FILES or "/" in fname or "\\" in fname:
                    continue
                target = _source_dir(fname) / fname
                data = zf.read(fname)
                tmp = target.with_suffix(".tmp")
                tmp.write_bytes(data)
                tmp.replace(target)
                restored.append(fname)
        logger.info(f"Restored {len(restored)} files from {safe_name}")
        return restored

    except Exception as e:
        logger.error(f"Restore failed from {safe_name}: {e}")
        return None


# ── Off-volume offload ──────────────────────────────────────────────────────

def _s3_client():
    """Build an S3-compatible client (AWS S3, Cloudflare R2, MinIO, …)."""
    import boto3
    from botocore.config import Config

    kwargs = {}
    if BACKUP_OFFLOAD_ENDPOINT:
        kwargs["endpoint_url"] = BACKUP_OFFLOAD_ENDPOINT
    if BACKUP_OFFLOAD_REGION:
        kwargs["region_name"] = BACKUP_OFFLOAD_REGION
    return boto3.client(
        "s3",
        aws_access_key_id=BACKUP_OFFLOAD_ACCESS_KEY or None,
        aws_secret_access_key=BACKUP_OFFLOAD_SECRET_KEY or None,
        config=Config(retries={"max_attempts": 3}, **kwargs),
    )


def offload_backup(name=None):
    """
    Upload a backup zip to off-volume S3-compatible storage.
    If name is None, uploads the most recent local backup.
    Returns the object key on success, None on failure.
    """
    if not BACKUP_OFFLOAD_ENABLED:
        return None
    if not BACKUP_OFFLOAD_BUCKET:
        logger.warning("BACKUP_OFFLOAD_ENABLED=1 but BACKUP_OFFLOAD_BUCKET not set; skipping offload")
        return None

    try:
        s3 = _s3_client()
    except Exception as e:
        logger.error(f"Offload failed: could not create S3 client: {e}")
        return None

    # Pick the file to offload.
    if name:
        src = BACKUP_DIR / os.path.basename(name)
        if not src.exists():
            logger.error(f"Offload failed: backup not found: {name}")
            return None
    else:
        backups = sorted(BACKUP_DIR.glob("*.zip"), key=lambda p: p.stat().st_mtime, reverse=True)
        if not backups:
            logger.warning("Offload skipped: no local backups to upload")
            return None
        src = backups[0]

    key = f"oillog-backups/{src.name}"
    try:
        s3.upload_file(str(src), BACKUP_OFFLOAD_BUCKET, key)
        logger.info(f"Offloaded backup to s3://{BACKUP_OFFLOAD_BUCKET}/{key}")
        return key
    except Exception as e:
        logger.error(f"Offload failed to upload {src.name}: {e}")
        return None


# ── Automatic scheduler ─────────────────────────────────────────────────────

def _scheduler_loop(interval):
    while not _scheduler_stop.wait(interval):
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

