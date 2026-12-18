"""
OILLOG — Flask server for Railway deployment
Serves mobile + admin PWA, password authentication, JSON-file storage on Railway volume, real-time sync API.

User accounts/roles ARE managed here in users_auth.json (Railway volume).
Admins create users via the Admin Panel "Users" page. Admin authentication supports TOTP. No credentials are hardcoded — all config comes from
Railway environment variables.
"""
import hashlib, hmac, json, logging, os, secrets, string, time
from pathlib import Path
from functools import wraps

from flask import Flask, jsonify, request, session, redirect, send_from_directory

import security
import business_store
from datetime import date, datetime
from zoneinfo import ZoneInfo
from decimal import Decimal, InvalidOperation
import backup  # scheduled + on-demand JSON backups

logger = logging.getLogger(__name__)
app = Flask(__name__)
DATA_DIR = Path(os.getenv("OILLOG_DATA_DIR", "/app/data"))
app.secret_key = security.persistent_secret(DATA_DIR)
from datetime import timedelta
app.config["PERMANENT_SESSION_LIFETIME"] = timedelta(days=30)
app.config["SESSION_REFRESH_EACH_REQUEST"] = False
app.config["SESSION_COOKIE_NAME"] = "oillog_session"
app.config["MAX_CONTENT_LENGTH"] = 2 * 1024 * 1024

# HTTPS-only session cookies.
app.config['SESSION_COOKIE_SECURE'] = True
app.config['SESSION_COOKIE_HTTPONLY'] = True
app.config['SESSION_COOKIE_SAMESITE'] = 'Lax'
app.config['SESSION_COOKIE_DOMAIN'] = None

# Browsers must revalidate on every load. The HTML shell is never cached at the
# HTTP layer, and versioned assets (?v=N) are only re-fetched when their URL
# changes — so a new deploy shows up on the very next page load.
@app.after_request
def _cache_headers(resp):
    ctype = resp.headers.get("Content-Type", "")
    if security.realm_route().startswith(("/auth/", "/api/")) or request.path in ("/admin", "/admin-login", "/logout", "/admin/logout"):
        resp.headers["Cache-Control"] = "no-store"
        resp.headers["Pragma"] = "no-cache"
    elif "text/html" in ctype:
        resp.headers["Cache-Control"] = "no-store, must-revalidate"
        resp.headers["Pragma"] = "no-cache"
    else:
        resp.headers["Cache-Control"] = "no-cache"
    return resp

DATA_DIR = Path(os.getenv("OILLOG_DATA_DIR", "/app/data"))
# Build stamp — bump this with every release. It is exposed at /api/version and
# echoed by the front-end, so a stale deployment or a stuck service-worker cache
# is instantly visible instead of silently serving an old layout.
# Must match the build baked into static/js/app.js (?v=N) and the service worker
# (oillog-vN), otherwise the client wipes its cache and reloads on every load.
APP_BUILD = "46"

# Roles allowed into the admin panel. Everyone else (e.g. "agent") only gets the mobile app.
ADMIN_ROLES = {"developer", "super_admin"}

DATA_DIR.mkdir(parents=True, exist_ok=True)

# ── Password-auth store ──────────────────────────────────────────────────────
# Existing OILLOG password accounts.
PASSWORDS_FILE = DATA_DIR / "users_auth.json"

def _load_passwords():
    return json.loads(PASSWORDS_FILE.read_text()) if PASSWORDS_FILE.exists() else {}

def _save_passwords(data):
    security.private_write(PASSWORDS_FILE, json.dumps(data, indent=2))

_hash_password = security.hash_password
_verify_password = security.verify_password
issue_session = security.install(app, DATA_DIR, _load_passwords, _save_passwords)

def _sanitize_user(u):
    """Return a user dict without sensitive fields."""
    if u is None:
        return None
    return {
        "username": u.get("username", ""),
        "name": u.get("name", ""),
        "role": u.get("role", "agent"),
        "createdAt": u.get("createdAt", 0),
    }

# ── File-backed stores ─────────────────────────────────────────────────────

def _read_json(name):
    if business_store.active(DATA_DIR):
        return business_store.read(DATA_DIR,name)
    return business_store.legacy_read(DATA_DIR,name)

def _write_json(name,data):
    if business_store.active(DATA_DIR):
        business_store.write_all(DATA_DIR,{name:data})
    else:
        security.private_write(DATA_DIR / name,json.dumps(data,ensure_ascii=False,allow_nan=False))

def initialize_storage():
    if os.getenv("OILLOG_STORAGE","json").lower()!="sqlite" and not business_store.active(DATA_DIR):
        return
    with backup.snapshot_lock():
        if not business_store.active(DATA_DIR):
            snapshot=backup.create_backup(label="before_sqlite",already_locked=True)
            if not snapshot or (backup.BACKUP_OFFLOAD_ENABLED and not snapshot.get("offloaded_to")):
                raise RuntimeError("Migration requires a verified backup; legacy data untouched")
        business_store.migrate(DATA_DIR)
    logger.warning("OILLOG SQLite storage ready; legacy business files retained")

def load_entries():
    return _read_json("entries.json")

def save_entries(entries):
    _write_json("entries.json", entries)

def load_activity():
    return _read_json("activity.json")

def log_activity(action, description, unit="", record_id=""):
    u = session.get("user") or {}
    rows = load_activity()
    rows.append({
        "id": f"{int(time.time()*1000)}_{secrets.token_hex(4)}",
        "action": action,
        "description": description,
        "unit": str(unit or ""),
        "recordId": str(record_id or ""),
        "user": u.get("name") or u.get("username") or "Unknown",
        "timestamp": int(time.time()*1000),
    })
    _write_json("activity.json", rows)

def load_units():
    return _read_json("units.json")

def save_units(units):
    _write_json("units.json", units)

def load_settings():
    s = _read_json("settings.json")
    if isinstance(s, dict):
        return s
    return {"T": 15000, "R": 500}

def save_settings(s):
    _write_json("settings.json", s)

# ── Auth helpers ──────────────────────────────────────────────────────────

def login_required(f):
    @wraps(f)
    def wrapper(*args, **kwargs):
        if not session.get("user"):
            return jsonify({"error": "unauthorized"}), 401
        return f(*args, **kwargs)
    return wrapper

@app.route("/auth/status", methods=["GET"])
def auth_status():
    if session.get("user"):
        return jsonify({"ok": True, "user": session["user"]})
    return jsonify({"ok": False, "user": None})

# ── Password auth ───────────────────────────────────────────────────────────

def admin_required(f):
    """Require an admin role (developer or super_admin)."""
    @wraps(f)
    def wrapper(*args, **kwargs):
        user = session.get("user")
        if not user:
            return jsonify({"error": "unauthorized"}), 401
        if security.realm() != "admin" or user.get("role") not in ADMIN_ROLES:
            return jsonify({"error": "forbidden_role"}), 403
        return f(*args, **kwargs)
    return wrapper

@app.route("/auth/register", methods=["POST"])
def register():
    data = request.json or {}
    username = (data.get("username") or "").strip().lower()
    password = data.get("password") or ""
    name = (data.get("name") or "").strip() or username
    # Self-registration never grants admin privileges.
    role = "agent"

    if not username or not password:
        return jsonify({"error": "missing_fields"}), 400
    if not security.valid_password(password):
        return jsonify({"error": "password_too_short"}), 400

    users = _load_passwords()
    if username in users:
        return jsonify({"error": "user_exists"}), 409

    users[username] = {
        "name": name,
        "password_hash": _hash_password(password),
        "role": role,
        "createdAt": int(time.time() * 1000),
    }
    _save_passwords(users)

    return issue_session(username, users[username])

# ── User management API (admin only) ────────────────────────────────────────

@app.route("/api/users", methods=["GET"])
@admin_required
def api_list_users():
    users = _load_passwords()
    result = []
    for username, u in users.items():
        result.append({
            "username": username,
            "name": u.get("name", username),
            "role": u.get("role", "agent"),
            "createdAt": u.get("createdAt", 0),
        })
    result.sort(key=lambda x: x["username"])
    return jsonify({"users": result})


@app.route("/api/users", methods=["POST"])
@admin_required
def api_create_user():
    data = request.json or {}
    username = (data.get("username") or "").strip().lower()
    password = data.get("password") or ""
    name = (data.get("name") or "").strip() or username
    role = (data.get("role") or "agent").strip().lower()

    if not username or not password:
        return jsonify({"error": "missing_fields"}), 400
    if not security.valid_password(password):
        return jsonify({"error": "password_too_short"}), 400
    if role not in ("agent", "developer", "super_admin"):
        return jsonify({"error": "invalid_role"}), 400

    users = _load_passwords()
    if username in users:
        return jsonify({"error": "user_exists"}), 409

    users[username] = {
        "name": name,
        "password_hash": _hash_password(password),
        "role": role,
        "createdAt": int(time.time() * 1000),
    }
    _save_passwords(users)
    return jsonify({"ok": True, "user": {
        "username": username, "name": name, "role": role,
        "createdAt": users[username]["createdAt"],
    }}), 201


@app.route("/api/users/<username>", methods=["PUT"])
@admin_required
def api_update_user(username):
    username = username.strip().lower()
    data = request.json or {}
    users = _load_passwords()
    if username not in users:
        return jsonify({"error": "not_found"}), 404

    user = users[username]
    if "name" in data:
        user["name"] = (data.get("name") or "").strip() or username
    if "role" in data:
        role = (data.get("role") or "").strip().lower()
        if role not in ("agent", "developer", "super_admin"):
            return jsonify({"error": "invalid_role"}), 400
        user["role"] = role
    if "password" in data and data.get("password"):
        if not security.valid_password(data["password"]):
            return jsonify({"error": "password_too_short"}), 400
        user["password_hash"] = _hash_password(data["password"])

    users[username] = user
    _save_passwords(users)
    return jsonify({"ok": True, "user": {
        "username": username, "name": user.get("name", username),
        "role": user.get("role", "agent"), "createdAt": user.get("createdAt", 0),
    }})


@app.route("/api/users/<username>", methods=["DELETE"])
@admin_required
def api_delete_user(username):
    username = username.strip().lower()
    users = _load_passwords()
    if username not in users:
        return jsonify({"error": "not_found"}), 404

    # Prevent deleting yourself
    if session.get("user", {}).get("id") == username:
        return jsonify({"error": "cannot_delete_self"}), 400

    del users[username]
    _save_passwords(users)
    return jsonify({"ok": True})


# ── API ──────────────────────────────────────────────────────────────────

@app.route("/api/sync")
@login_required
def api_sync():
    """Return all data for real-time sync."""
    entries = load_entries()
    units = load_units()
    settings = load_settings()
    # Return newest first
    entries.sort(key=lambda e: e.get("createdAt", 0), reverse=True)
    return jsonify({
        "entries": entries,
        "units": units,
        "settings": settings,
    })

@app.route("/api/activity", methods=["GET"])
@login_required
def api_activity():
    rows = load_activity()
    rows.sort(key=lambda a: a.get("timestamp", 0), reverse=True)
    return jsonify(rows)

@app.route("/api/notifications", methods=["GET"])
@login_required
def api_notifications():
    # A dedicated attention feed, not the audit log.
    username=session["user"].get("username")
    account=_load_passwords().get(username,{})
    alerts=[]
    if not account.get("totp"):
        alerts.append({"id":"security-2fa","title":"Secure your account","detail":"Two-factor authentication is not enabled.","icon":"shield-warning","target":"settings","kind":"security"})
    return jsonify(alerts)

def validated_entry(data, existing=None):
    if not isinstance(data,dict):
        return None,"invalid_record"
    try:
        unit=str(data.get("unit","")).strip()
        kind=data.get("type")
        measure=data.get("unitOfValue")
        if kind not in ("T","R") or measure not in ("mi","hr"):
            return None,"invalid_equipment"
        if not unit or len(unit)>64 or any(ord(c)<32 for c in unit):
            return None,"invalid_unit"
        raw_date=data.get("date")
        day=date.fromisoformat(raw_date)
        if day.isoformat()!=raw_date or day>datetime.now(ZoneInfo("America/Chicago")).date():
            return None,"invalid_date"
        reading=Decimal(str(data.get("value")))
        if not reading.is_finite() or reading<0 or reading>Decimal("1000000000") or reading!=reading.to_integral_value():
            return None,"invalid_reading"
        if existing is None and (not isinstance(data.get("id"),str) or not 1<=len(data["id"])<=128):
            return None,"invalid_record"
        result=dict(existing or data)
        result.update(unit=unit,type=kind,unitOfValue=measure,date=day.isoformat(),value=str(int(reading)))
        if existing is None:
            result["addedBy"]=session.get("user",{}).get("first_name") or session.get("user",{}).get("username") or "Unknown"
            result["createdAt"]=int(time.time()*1000)
        else:
            result["editedAt"]=int(time.time()*1000)
        result.pop("confirmDuplicate",None)
        return result,None
    except (ValueError,TypeError,InvalidOperation,OverflowError):
        return None,"invalid_record"

def duplicate_record(entries,data,exclude=None):
    for row in entries:
        if not isinstance(row,dict) or str(row.get("id"))==str(exclude):
            continue
        try:
            if (str(row.get("unit","")).strip().casefold()==data["unit"].casefold()
                and row.get("type")==data["type"] and row.get("date")==data["date"]
                and row.get("unitOfValue")==data["unitOfValue"] and Decimal(str(row.get("value")))==Decimal(data["value"])):
                return True
        except (InvalidOperation,ValueError,TypeError):
            pass
    return False

@app.route("/api/entries", methods=["POST"])
@login_required
def api_create_entry():
    data = request.json or {}
    if not isinstance(data,dict) or not isinstance(data.get("id"),str) or not 1<=len(data["id"])<=128:
        return jsonify({"error":"invalid_record"}),400
    entries = load_entries()
    # Offline-first clients may retry the same record. Treat the id as an
    # idempotency key so reconnecting never creates duplicates.
    for existing in entries:
        if str(existing.get("id")) == str(data.get("id")):
            return jsonify(existing), 200
    validated,error=validated_entry(data)
    if error:
        return jsonify(error=error),400
    if duplicate_record(entries,validated) and data.get("confirmDuplicate") is not True:
        return jsonify(error="duplicate_record"),409
    data=validated
    entries.append(data)
    save_entries(entries)
    log_activity("added", f"Added {data.get('type','').replace('T','Truck').replace('R','Reefer')} unit #{data.get('unit','')}", data.get('unit',''), data.get('id',''))
    return jsonify(data), 201

@app.route("/api/entries/<entry_id>", methods=["PUT"])
@login_required
def api_update_entry(entry_id):
    data = request.json or {}
    entries = load_entries()
    for i, e in enumerate(entries):
        if str(e.get("id")) == entry_id:
            validated,error=validated_entry(data,e)
            if error:
                return jsonify(error=error),400
            if duplicate_record(entries,validated,entry_id) and data.get("confirmDuplicate") is not True:
                return jsonify(error="duplicate_record"),409
            data=validated
            entries[i] = data
            save_entries(entries)
            changes=[]
            if str(e.get('date','')) != str(data.get('date','')): changes.append(f"date {e.get('date','')} → {data.get('date','')}")
            if str(e.get('type','')) != str(data.get('type','')): changes.append(f"type {e.get('type','')} → {data.get('type','')}")
            if str(e.get('unit','')) != str(data.get('unit','')): changes.append(f"unit #{e.get('unit','')} → #{data.get('unit','')}")
            if str(e.get('value','')) != str(data.get('value','')): changes.append(f"reading {e.get('value','')} → {data.get('value','')}")
            detail = ', '.join(changes) if changes else 'record details updated'
            log_activity("edited", f"Edited unit #{data.get('unit', e.get('unit',''))} · {detail}", data.get('unit', e.get('unit','')), entry_id)
            return jsonify(data)
    return jsonify({"error": "not_found"}), 404

@app.route("/api/entries/<entry_id>", methods=["DELETE"])
@login_required
def api_delete_entry(entry_id):
    entries = load_entries()
    deleted = next((e for e in entries if e.get("id") == entry_id), None)
    new_entries = [e for e in entries if e.get("id") != entry_id]
    if len(new_entries) < len(entries):
        save_entries(new_entries)
        log_activity("deleted", f"Deleted unit #{(deleted or {}).get('unit','')}", (deleted or {}).get('unit',''), entry_id)
        return jsonify({"ok": True})
    return jsonify({"error": "not_found"}), 404

@app.route("/api/entries", methods=["DELETE"])
@admin_required
def api_delete_all_entries():
    """Wipe ALL oil change records (admin roles only)."""
    save_entries([])
    log_activity("deleted_all", "Wiped all oil change records")
    return jsonify({"ok": True})

@app.route("/api/units/<path:unit_key>", methods=["POST"])
@login_required
def api_save_unit(unit_key):
    data = request.json or {}
    try:
        val=Decimal(str(data.get("currentValue")))
        if not val.is_finite() or val<0 or val>Decimal("1000000000") or val!=val.to_integral_value():
            raise ValueError()
        if not unit_key.startswith(("T_","R_")) or len(unit_key)>66:
            raise ValueError()
        val=int(val)
    except (ValueError,TypeError,InvalidOperation):
        return jsonify(error="invalid_reading"),400
    units = load_units()
    unit_key = matching_unit_key(units, unit_key)
    profile = dict(units.get(unit_key) or {})
    profile.update(currentValue=val, updatedAt=int(time.time() * 1000),
                   updatedBy=session["user"].get("first_name", ""))
    units[unit_key] = profile
    save_units(units)
    return jsonify(profile)


def matching_unit_key(units, key):
    matches = [k for k in units if k.casefold() == key.casefold()]
    return max(matches, key=lambda k: (units[k] or {}).get("updatedAt") or 0) if matches else key


@app.route("/api/maintenance/plan", methods=["POST"])
@login_required
def api_maintenance_plan():
    data = request.get_json(silent=True)
    if not isinstance(data, dict):
        return jsonify(error="invalid_plan"), 400
    kind, unit = data.get("type"), data.get("unit")
    if kind not in ("T", "R") or not isinstance(unit, str) or not unit.strip() or len(unit.strip()) > 64 or any(ord(c)<32 for c in unit):
        return jsonify(error="invalid_unit"), 400
    unit = unit.strip()
    units = load_units()
    key = matching_unit_key(units, kind + "_" + unit)
    # A plan is only for a known unit; the existing oil-change flow creates new units.
    if key not in units and not any(e.get("type")==kind and str(e.get("unit","")).strip().casefold()==unit.casefold() for e in load_entries()):
        return jsonify(error="unknown_unit"), 404
    profile = dict(units.get(key) or {})
    old = profile.get("maintenancePlan") or {}
    if data.get("cancel") is True:
        if "maintenancePlan" not in profile:
            return jsonify({"key":key,"profile":profile})
        profile.pop("maintenancePlan")
        action, detail = "maintenance_cancelled", f"Cancelled planned service for #{unit}"
    else:
        try:
            raw = data.get("date")
            planned = date.fromisoformat(raw)
            today = datetime.now(ZoneInfo("America/Chicago")).date()
            if planned.isoformat()!=raw or (planned<today and raw!=old.get("date")) or planned>today+timedelta(days=3660):
                raise ValueError()
            note = data.get("note", "")
            if not isinstance(note,str) or len(note)>240:
                raise ValueError()
            profile["maintenancePlan"] = {"date": raw, "note": note.strip(),
                "createdAt": int(time.time()*1000), "createdBy": session["user"].get("first_name", "")}
        except (TypeError, ValueError, OverflowError):
            return jsonify(error="invalid_plan"),400
        action, detail = "maintenance_planned", f"Planned {kind} #{unit} for {raw}"
    units[key] = profile
    save_units(units)
    log_activity(action, detail, unit)
    return jsonify({"key":key,"profile":profile})

@app.route("/api/settings", methods=["PUT"])
@admin_required
def api_update_settings():
    data = request.json or {}
    safe=load_settings()
    try:
        for kind in ("T","R"):
            if kind in data:
                value=Decimal(str(data[kind]))
                if not value.is_finite() or not 0<value<=1000000000 or value!=value.to_integral_value():
                    raise ValueError()
                safe[kind]=int(value)
    except (ValueError,TypeError,InvalidOperation):
        return jsonify(error="invalid_interval"),400
    save_settings(safe)
    return jsonify(safe)


# ── Backup API (admin only) ───────────────────────────────────────────────

@app.route("/api/backup", methods=["POST"])
@admin_required
def api_create_backup():
    """Trigger an on-demand backup. Optional JSON body: { "label": "..." }."""
    data = request.json or {}
    label = data.get("label")
    result = backup.create_backup(label=label, already_locked=True)
    if not result:
        return jsonify({"error": "backup_failed"}), 500
    return jsonify({"ok": True, "backup": result}), 201


@app.route("/api/backups", methods=["GET"])
@admin_required
def api_list_backups():
    """List all stored backups (newest first)."""
    backups=backup.list_backups()
    return jsonify({"backups":backups,"count":len(backups),"storage":"sqlite" if business_store.active(DATA_DIR) else "json","automatic":backup.AUTO_BACKUP,"encrypted_offload":backup.BACKUP_OFFLOAD_ENABLED})


@app.route("/api/backup/verify/<path:name>", methods=["GET"])
@admin_required
def api_verify_backup(name):
    result=backup.verify_backup(name)
    return (jsonify(result),200) if result else (jsonify(error="verification_failed"),400)

@app.route("/api/backup/offload", methods=["POST"])
@admin_required
def api_offload_backup():
    """Copy the latest local backup to off-volume storage (S3/R2/MinIO)."""
    key = backup.offload_backup()
    if not key:
        return jsonify({"error": "offload_failed"}), 500
    return jsonify({"ok": True, "offloaded_to": key})


@app.route("/api/backup/restore/<path:name>", methods=["POST"])
@admin_required
def api_restore_backup(name):
    """Restore data files from a named backup snapshot (destructive)."""
    if (request.get_json(silent=True) or {}).get("confirm") != name:
        return jsonify(error="confirmation_required"),400
    if not backup.verify_backup(name):
        return jsonify(error="verification_failed"),400
    pre_restore=backup.create_backup(label="before_restore",already_locked=True)
    if not pre_restore or (backup.BACKUP_OFFLOAD_ENABLED and not pre_restore.get("offloaded_to")):
        return jsonify(error="backup_failed"),500
    restored = backup.restore_backup(name)
    if restored is None:
        return jsonify({"error": "backup_not_found"}), 404
    return jsonify({"ok": True, "restored": restored})


# ── Serve static files ────────────────────────────────────────────────────
# Layout: static/pages/*.html, static/css/*.css, static/js/*.js,
#         static/icons/*.png, static/manifest.json, static/service-worker.js

FRONTEND_DIR = Path(__file__).parent / "static"
PAGES_DIR = FRONTEND_DIR / "pages"

@app.route("/")
def serve_index():
    ua = request.headers.get('User-Agent', '').lower()
    is_mobile = any(k in ua for k in ('android', 'webos', 'iphone', 'ipad', 'ipod',
                                       'blackberry', 'windows phone', 'mobile',
                                       'silk', 'kindle', 'playbook', 'bb10'))
    if is_mobile or request.args.get('mode') == 'mobile':
        return send_from_directory(str(PAGES_DIR), "app-mobile.html")
    return send_from_directory(str(PAGES_DIR), "app-desktop.html")

@app.route("/mobile")
def serve_mobile():
    return send_from_directory(str(PAGES_DIR), "app-mobile.html")

@app.route("/desktop")
def serve_desktop():
    return send_from_directory(str(PAGES_DIR), "app-desktop.html")

@app.route("/admin-login")
def serve_admin_login():
    return send_from_directory(str(PAGES_DIR), "admin-login.html")

@app.route("/admin")
def serve_admin():
    if session.get("user", {}).get("role") not in ADMIN_ROLES:
        return redirect("/admin-login")
    return send_from_directory(str(PAGES_DIR), "admin.html")

@app.route("/web")
def serve_web():
    # /web is retired — the mobile app at / is the single app for mobile + PC
    return redirect("/", code=301)

@app.route("/<path:filename>")
def serve_static(filename):
    return send_from_directory(str(FRONTEND_DIR), filename)

# ── Health check ─────────────────────────────────────────────────────────────
@app.route("/api/version")
def api_version():
    """Current build stamp. The front-end compares this with the build baked
    into its own JS: a mismatch means a fresh deploy is live, so the page
    clears its cached shell and reloads instead of silently showing the old
    layout."""
    return jsonify({"build": APP_BUILD})

@app.route("/health")
def health():
    return jsonify({
        "ok": True,
        "build": APP_BUILD,
        "time": time.time(),
        "data_dir": str(DATA_DIR),
        "storage": "sqlite" if business_store.active(DATA_DIR) else "json",
    })


# The admin's browser uses /admin/auth and /admin/api exclusively. The same
# data handlers keep both workspaces on the existing business records.
for rule in list(app.url_map.iter_rules()):
    if (rule.rule.startswith("/api/") or
        (rule.rule.startswith("/auth/") and rule.rule != "/auth/register") or
        rule.rule == "/logout"):
        app.add_url_rule("/admin" + rule.rule, endpoint="admin_realm_" + rule.endpoint,
                         view_func=app.view_functions[rule.endpoint],
                         methods=rule.methods - {"HEAD", "OPTIONS"})

# Stale admin clients must reload instead of accidentally signing in to the app.
@app.post("/auth/password-admin")
def retired_admin_login():
    return jsonify(ok=False, error="reload_admin_login"), 409

# ── Main ──────────────────────────────────────────────────────────────────

if __name__ != "__main__" and (os.getenv("OILLOG_STORAGE","json").lower()=="sqlite" or business_store.active(DATA_DIR)):
    initialize_storage()

if __name__ == "__main__":
    port = int(os.getenv("PORT", 8080))
    debug = os.getenv("FLASK_DEBUG", "").lower() in ("1", "true", "yes", "on")
    initialize_storage()
    backup.start_scheduler()
    app.run(host="0.0.0.0", port=port, debug=debug)



