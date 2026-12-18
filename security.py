"""OILLOG-only authentication. Persistent security state on the existing volume."""
import base64
import hashlib
import hmac
import io
import json
import os
import secrets
import time
import fcntl
from pathlib import Path
from urllib.parse import unquote

import pyotp
import qrcode
from cryptography.fernet import Fernet
from flask import g, jsonify, request, session
from flask.sessions import SecureCookieSessionInterface
from werkzeug.security import generate_password_hash, check_password_hash

ADMIN = {"developer", "super_admin"}
DAY = 86400

def realm():
    return "admin" if request.path == "/admin" or request.path.startswith("/admin/") else "app"

def realm_route():
    return request.path[6:] if request.path.startswith("/admin/") else request.path

def allowed_role(user, scope):
    role = user.get("role", "agent")
    return role in ADMIN if scope == "admin" else role == "agent"

class RealmSessionInterface(SecureCookieSessionInterface):
    """Separate signed cookies; admin cookies are sent only under /admin."""
    def get_cookie_name(self, app):
        return "oillog_admin_session" if realm() == "admin" else super().get_cookie_name(app)

    def get_cookie_path(self, app):
        return "/admin" if realm() == "admin" else super().get_cookie_path(app)


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()

def private_write(path, data):
    tmp = path.with_name(path.name + "." + secrets.token_hex(8))
    try:
        with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), "w") as file:
            file.write(data)
            file.flush()
            os.fsync(file.fileno())
        os.replace(tmp, path)
    finally:
        tmp.unlink(missing_ok=True)

def persistent_secret(directory):
    directory.mkdir(parents=True, exist_ok=True)
    key = directory / ".session-key"
    with open(directory / ".key-lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        if not key.exists():
            private_write(key, secrets.token_hex(48))
        return os.environ.get("OILLOG_SECRET") or key.read_text()

def hash_password(password):
    return generate_password_hash(password, method="scrypt:32768:8:3")

def verify_password(password, stored):
    if not isinstance(password, str) or len(password) > 256 or not isinstance(stored, str):
        return False
    if stored.startswith(("scrypt:", "pbkdf2:")):
        try:
            return check_password_hash(stored, password)
        except (ValueError, TypeError):
            return False
    if "$" in stored:
        salt, hashed = stored.split("$", 1)
        return hmac.compare_digest(digest(salt + ":" + password), hashed)
    return hmac.compare_digest(digest(password), stored)

def valid_password(value):
    return isinstance(value, str) and 12 <= len(value) <= 256

def install(app, directory, load_users, save_users):
    app.session_interface = RealmSessionInterface()
    statefile = directory / "security_state.json"
    cipher = Fernet(base64.urlsafe_b64encode(hashlib.sha256(("totp:" + app.secret_key).encode()).digest()))
    dummy = hash_password(secrets.token_hex(20))

    def save():
        private_write(statefile, json.dumps(g.security, separators=(",", ":")))

    def error(code, status=400):
        return jsonify(ok=False, error=code), status

    def revoke(username):
        for key, value in list(g.security["sessions"].items()):
            if value["username"] == username:
                del g.security["sessions"][key]
        save()

    def fingerprint(user):
        return digest(user.get("password_hash", "") + ":" + user.get("role", "agent") + ":" + user.get("totp", ""))

    @app.before_request
    def validate_session():
        if request.method in ("POST", "PUT", "PATCH", "DELETE"):
            # Same-origin JSON requests only. Do not trust forwarded host headers.
            origin = request.headers.get("Origin")
            expected = "https://" + request.host
            if origin and origin != expected and not (app.testing and origin == request.host_url.rstrip("/")):
                return error("invalid_origin", 403)
            if request.headers.get("Sec-Fetch-Site") == "cross-site":
                return error("invalid_origin", 403)
        path = realm_route()
        if not (path.startswith(("/auth/", "/api/")) or path in ("/admin", "/logout", "/admin-login")):
            return
        g.security_lock = open(directory / ".security-lock", "a")
        fcntl.flock(g.security_lock, fcntl.LOCK_EX)
        g.security = json.loads(statefile.read_text()) if statefile.exists() else {}
        for key in ("sessions", "attempts", "used_recovery", "account_vaults"):
            g.security.setdefault(key, {})
        now = time.time()
        changed = False
        for group, expiry in (("sessions", "expires"), ("attempts", "expires"), ("account_vaults", "expires")):
            for key, value in list(g.security[group].items()):
                if value[expiry] <= now:
                    del g.security[group][key]
                    changed = True
        if changed:
            save()
        if request.path == "/auth/register" and request.method == "POST" and limited("register:" + ip(), 20):
            return error("rate_limited", 429)
        sid = session.get("sid", "")
        record = g.security["sessions"].get(digest(sid)) if sid else None
        user = load_users().get(record["username"]) if record else None
        # Existing ordinary user sessions survive the upgrade. Unscoped old
        # administrator sessions never authenticate to either new realm.
        if (not user or record.get("pending") or record.get("realm", "app") != realm()
                or not allowed_role(user, realm()) or record["fingerprint"] != fingerprint(user)):
            session.pop("user", None)
            session.pop("sid", None)
        else:
            username = record["username"]
            session["user"] = {"id": username, "username": username, "first_name": user.get("name", username),
                               "role": user.get("role", "agent"), "method": "password", "photo_url": "",
                               "auth_date": str(record["created"])}
        # Session validation is request-local. An old in-flight status request
        # must never overwrite a newer login cookie or delete it on arrival.
        # Explicit login, logout, MFA and password-change handlers still write.
        session.modified = False
        # An old tab may still have an unsent queue while another tab changes
        # the browser account. The header is a consistency assertion, not auth.
        expected_account = request.headers.get("X-OILLOG-Account")
        if realm()=="app" and path.startswith("/api/") and expected_account and session.get("user"):
            if unquote(expected_account)!=session["user"]["username"]:
                return error("account_changed",409)

    @app.teardown_request
    def release(exc):
        lock = g.pop("security_lock", None)
        if lock:
            lock.close()

    @app.after_request
    def no_cache(response):
        if realm_route().startswith(("/auth/", "/api/")) or request.path in ("/admin", "/admin-login", "/logout", "/admin/logout"):
            response.headers["Cache-Control"] = "no-store"
        return response

    def limited(key, limit=8, window=600):
        key = digest(key)
        record = g.security["attempts"].get(key, {"count": 0, "expires": time.time() + window})
        if record["count"] >= limit:
            return True
        record["count"] += 1
        g.security["attempts"][key] = record
        save()
        return False

    def ip():
        # Railway terminates HTTPS. Ignore arbitrary client forwarding chains.
        return request.remote_addr or "unknown"

    # A separate opaque HttpOnly browser key authorizes remembered agent
    # sessions only. The browser never gets the vault's session digests.
    VAULT_COOKIE = "oillog_accounts"
    def vault(create=False):
        if realm() != "app":
            return None, None
        token = request.cookies.get(VAULT_COOKIE, "")
        key = digest(token) if token and len(token) <= 100 else ""
        data = g.security["account_vaults"].get(key)
        if data is None and create:
            token = secrets.token_urlsafe(32)
            data = {"expires": int(time.time()) + 30*DAY, "slots": {}, "active": None}
            g.security["account_vaults"][digest(token)] = data
        return token, data

    def valid_slots(data):
        if not data:
            return {}
        users = load_users()
        valid = {}
        changed = False
        for username, sid_key in list(data["slots"].items()):
            row = g.security["sessions"].get(sid_key)
            user = users.get(username)
            if (row and user and row.get("username")==username and row.get("realm")=="app"
                    and row.get("remember") and not row.get("pending")
                    and row["expires"]>time.time() and allowed_role(user,"app")
                    and row.get("fingerprint")==fingerprint(user)):
                valid[username]=(sid_key,row,user)
            else:
                data["slots"].pop(username,None)
                changed = True
        if data.get("active") and data["active"] not in valid:
            data["active"] = None
            changed = True
        if changed:
            save()
        return valid

    def vault_cookie(response, token, data):
        if data:
            response.set_cookie(VAULT_COOKIE, token, max_age=max(1,int(data["expires"]-time.time())),
                                secure=True, httponly=True, samesite="Strict", path="/auth")
        return response

    def remember_session(response, username, sid, activate=True):
        token, data = vault(True)
        if not data:
            return response
        valid_slots(data)
        slots=data["slots"]
        old=slots.get(username)
        if old and old!=digest(sid):
            g.security["sessions"].pop(old,None)
        if username not in slots and len(slots)>=6:
            # Keep existing sessions valid, but forget the oldest picker slot.
            slots.pop(next(iter(slots)))
        slots[username]=digest(sid)
        data["active"]=username if activate else None
        row=g.security["sessions"][digest(sid)]
        data["expires"]=max(data["expires"],row["expires"])
        save()
        return vault_cookie(response,token,data)

    @app.get("/auth/accounts")
    def saved_accounts():
        if realm()!="app":
            return error("forbidden_role",403)
        _,data=vault()
        slots=valid_slots(data)
        active=session.get("user",{}).get("username")
        return jsonify(accounts=[{"username":name,"name":user.get("name",name),"expires":row["expires"],"current":name==active}
                                 for name,(_,row,user) in slots.items()])

    @app.post("/auth/accounts/leave")
    def leave_account():
        if realm()!="app":
            return error("forbidden_role",403)
        sid=session.get("sid","")
        row=g.security["sessions"].get(digest(sid)) if sid else None
        response=jsonify(ok=True)
        if row and session.get("user") and row.get("remember"):
            response=remember_session(response,row["username"],sid,activate=False)
        elif row:
            g.security["sessions"].pop(digest(sid),None)
        # An intentional return to the chooser must not be auto-restored.
        _,data=vault()
        if data:
            data["active"]=None
        if session.get("pending"):
            g.security["sessions"].pop(digest(session["pending"]),None)
        session.clear()
        save()
        return response

    def activate_saved(data, username, selected):
        old,row,user=selected
        current_sid=session.get("sid","")
        # Choosing the already-active account is idempotent.
        if current_sid and digest(current_sid)==old and session.get("user"):
            data["active"]=username
            save()
            return jsonify(ok=True,user=session["user"],remembered=True)
        if current_sid and digest(current_sid)!=old:
            previous=g.security["sessions"].get(digest(current_sid))
            if previous and digest(current_sid) not in data["slots"].values():
                g.security["sessions"].pop(digest(current_sid),None)
        if session.get("pending"):
            g.security["sessions"].pop(digest(session["pending"]),None)
        # Rotate the bearer credential, never extend its original expiry.
        sid=secrets.token_urlsafe(32)
        g.security["sessions"].pop(old,None)
        row.pop("enrollment",None)
        g.security["sessions"][digest(sid)]=row
        data["slots"][username]=digest(sid)
        data["active"]=username
        session.clear()
        session["sid"]=sid
        session.permanent=True
        session["user"]={"id":username,"username":username,"first_name":user.get("name",username),
                         "role":"agent","method":"password","photo_url":"","auth_date":str(row["created"])}
        save()
        return jsonify(ok=True,user=session["user"],remembered=True)

    @app.post("/auth/accounts/choose")
    def choose_account():
        if realm()!="app":
            return error("forbidden_role",403)
        token,data=vault()
        if not data:
            return error("saved_session_expired",401)
        limit_key="account-switch:"+digest(token)
        if limited(limit_key,60):
            return error("rate_limited",429)
        username=body().get("username")
        selected=valid_slots(data).get(username) if isinstance(username,str) else None
        if not selected:
            return error("saved_session_expired",401)
        # Successful switches are not failed authentication attempts.
        g.security["attempts"].pop(digest(limit_key),None)
        return activate_saved(data,username,selected)

    @app.post("/auth/accounts/resume")
    def resume_account():
        if realm()!="app":
            return error("forbidden_role",403)
        # Never bypass an explicitly started, outstanding second-factor login.
        nonce=session.get("pending")
        if nonce:
            pending=g.security["sessions"].get(digest(nonce))
            user=load_users().get(pending["username"]) if pending else None
            if (pending and pending.get("pending") and pending.get("realm")=="app"
                    and user and allowed_role(user,"app") and pending["fingerprint"]==fingerprint(user)):
                return jsonify(ok=False,mfa_required=True,username=pending["username"],remembered=bool(pending.get("remember")))
            session.clear()
            return jsonify(ok=False,error="challenge_expired")
        _,data=vault()
        sid=session.get("sid")
        if sid and session.get("user"):
            row=g.security["sessions"].get(digest(sid))
            if row and row.get("remember"):
                response=jsonify(ok=True,user=session["user"],remembered=True)
                # Repair missing legacy vault cookies only from a verified session.
                selected=valid_slots(data).get(row["username"])
                if not selected or selected[0]!=digest(sid):
                    return remember_session(response,row["username"],sid)
                if data.get("active")!=row["username"]:
                    data["active"]=row["username"]
                    save()
                return response
            if data and data.get("active"):
                data["active"]=None
                save()
            return jsonify(ok=True,user=session["user"],remembered=False)
        # Only restore the explicitly active remembered account. Returning to the
        # chooser or signing out clears this marker; expired/revoked slots fail closed.
        selected=valid_slots(data)
        username=data.get("active") if data else None
        if username and username in selected:
            return activate_saved(data,username,selected[username])
        return jsonify(ok=False)

    @app.post("/auth/accounts/cancel-challenge")
    def cancel_challenge():
        if realm()!="app":
            return error("forbidden_role",403)
        nonce=session.get("pending")
        if nonce:
            g.security["sessions"].pop(digest(nonce),None)
            session.clear()
            save()
        return jsonify(ok=True)

    @app.post("/auth/accounts/forget")
    def forget_account():
        if realm()!="app":
            return error("forbidden_role",403)
        _,data=vault()
        username=body().get("username")
        if not isinstance(username,str) or not data:
            return error("saved_session_expired",401)
        slot=data["slots"].pop(username,None)
        if data.get("active")==username:
            data["active"]=None
        if slot:
            g.security["sessions"].pop(slot,None)
            if session.get("sid") and digest(session["sid"])==slot:
                session.clear()
            save()
        return jsonify(ok=True)

    def issue(username, user, remember=False):
        if not allowed_role(user, realm()):
            return error("forbidden_role", 403)
        old = session.get("sid")
        if old:
            _, data = vault()
            prior = g.security["sessions"].get(digest(old))
            if not (data and prior and prior.get("username") != username and digest(old) in data["slots"].values()):
                g.security["sessions"].pop(digest(old), None)
        if realm()=="app" and not remember:
            _, data=vault()
            if data:
                data["active"]=None
                forgotten=data["slots"].pop(username,None)
                if forgotten:
                    g.security["sessions"].pop(forgotten,None)
        session.clear()
        sid = secrets.token_urlsafe(32)
        now = int(time.time())
        g.security["sessions"][digest(sid)] = {"username": username, "fingerprint": fingerprint(user),
            "realm": realm(), "created": now, "expires": now + (30 * DAY if remember else 12 * 3600),
            "device": request.user_agent.string[:160], "remember": bool(remember)}
        session["sid"] = sid
        session.permanent = bool(remember)
        session["user"] = {"id": username, "username": username, "first_name": user.get("name", username),
                           "role": user.get("role", "agent"), "method": "password", "photo_url": "", "auth_date": str(now)}
        save()
        response=jsonify(ok=True, user=session["user"],remembered=bool(remember))
        return remember_session(response,username,sid) if remember and realm()=="app" else response

    def body():
        value = request.get_json(silent=True)
        return value if isinstance(value, dict) else {}

    def check_factor(user, code):
        if not isinstance(code, str):
            return False
        code = code.strip()
        hashes = user.get("recovery_codes", [])
        match = digest(code)
        if match in hashes:
            hashes.remove(match)
            return True
        if len(code) != 6 or not code.isascii() or not code.isdigit():
            return False
        totp = pyotp.TOTP(cipher.decrypt(user["totp"].encode()).decode())
        step = int(time.time()) // 30
        for n in (step, step - 1):
            if n > user.get("last_totp_step", -1) and hmac.compare_digest(totp.at(n * 30), code):
                user["last_totp_step"] = n
                return True
        return False

    @app.post("/auth/password")
    def password_login():
        data = body()
        username = str(data.get("username") or "").strip().lower()[:128]
        password = data.get("password", "")
        if limited("password-ip:" + ip(), 200) or limited("password-user:" + username):
            return error("rate_limited", 429)
        users = load_users()
        user = users.get(username)
        if not verify_password(password, user.get("password_hash", "") if user else dummy) or not user:
            return error("invalid_credentials", 401)
        if not allowed_role(user, realm()):
            return error("forbidden_role", 403)
        g.security["attempts"].pop(digest("password-user:" + username), None)
        if not user.get("password_hash", "").startswith("scrypt:"):
            user["password_hash"] = hash_password(password)
            save_users(users)
        if user.get("totp"):
            _,data_vault=vault()
            if data_vault:
                data_vault["active"]=None
            prior_sid=session.get("sid")
            if prior_sid and (not data_vault or digest(prior_sid) not in data_vault["slots"].values()):
                g.security["sessions"].pop(digest(prior_sid),None)
            prior_pending=session.get("pending")
            if prior_pending:
                g.security["sessions"].pop(digest(prior_pending),None)
            session.clear()
            nonce = secrets.token_urlsafe(32)
            session["pending"] = nonce
            g.security["sessions"][digest(nonce)] = {"username": username, "fingerprint": fingerprint(user),
                "realm": realm(), "expires": time.time()+300, "pending": True, "remember": data.get("remember") is True}
            save()
            return jsonify(ok=True, mfa_required=True)
        return issue(username, user, data.get("remember") is True)

    @app.post("/auth/mfa")
    def verify_mfa():
        nonce = session.get("pending", "")
        record = g.security["sessions"].get(digest(nonce), {})
        if not record.get("pending") or record.get("realm") != realm():
            return error("challenge_expired", 401)
        username = record["username"]
        if limited("mfa:" + username):
            return error("rate_limited", 429)
        users = load_users()
        user = users.get(username)
        if not user or not allowed_role(user, realm()) or fingerprint(user) != record["fingerprint"] or not check_factor(user, body().get("code")):
            return error("invalid_code", 401)
        save_users(users)
        g.security["attempts"].pop(digest("mfa:" + username),None)
        del g.security["sessions"][digest(nonce)]
        return issue(username, user, record["remember"])

    def current():
        username = session.get("user", {}).get("username")
        users = load_users()
        return username, users, users.get(username)

    @app.post("/auth/profile")
    def profile():
        username, users, user = current()
        if not user:
            return error("unauthorized", 401)
        name = body().get("name")
        if not isinstance(name, str) or not 1 <= len(name.strip()) <= 80:
            return error("invalid_name")
        user["name"] = name.strip()
        save_users(users)
        return jsonify(ok=True)

    @app.get("/auth/security")
    def details():
        username, _, user = current()
        if not user:
            return error("unauthorized", 401)
        sid = digest(session["sid"])
        sessions = [{"id": key, "current": key == sid, "created": row["created"], "expires": row["expires"], "device": row["device"]}
                    for key, row in g.security["sessions"].items() if row["username"] == username and row.get("realm", "app") == realm() and not row.get("pending")]
        return jsonify(username=username, enabled=bool(user.get("totp")), recovery_remaining=len(user.get("recovery_codes", [])), sessions=sessions)

    @app.post("/auth/security/enroll")
    def enroll():
        username, _, user = current()
        if not user:
            return error("unauthorized", 401)
        if limited("security:" + username):
            return error("rate_limited", 429)
        if user.get("totp") or not verify_password(body().get("password"), user["password_hash"]):
            return error("invalid_credentials", 403)
        seed = pyotp.random_base32()
        session_key = digest(session["sid"])
        g.security["sessions"][session_key]["enrollment"] = {"seed": cipher.encrypt(seed.encode()).decode(), "expires": time.time()+300}
        save()
        uri = pyotp.TOTP(seed).provisioning_uri(name=username, issuer_name="OILLOG")
        image = io.BytesIO()
        qrcode.make(uri).save(image, format="PNG")
        return jsonify(seed=seed, qr="data:image/png;base64," + base64.b64encode(image.getvalue()).decode())

    @app.post("/auth/security/confirm")
    def confirm():
        username, users, user = current()
        if not user:
            return error("unauthorized", 401)
        if limited("security:" + username):
            return error("rate_limited", 429)
        entry = g.security["sessions"][digest(session["sid"])].get("enrollment")
        if user.get("totp") or not entry or entry["expires"] <= time.time():
            return error("challenge_expired")
        candidate = dict(user, totp=entry["seed"])
        if not check_factor(candidate, body().get("code")):
            return error("invalid_code", 401)
        codes = [secrets.token_hex(10) for _ in range(10)]
        candidate["recovery_codes"] = [digest(code) for code in codes]
        users[username] = candidate
        save_users(users)
        remember = session.permanent
        revoke(username)
        response=issue(username, candidate, remember)
        response.set_data(json.dumps({"ok":True,"recovery_codes":codes}))
        return response

    @app.post("/auth/security/password")
    def change_password():
        username, users, user = current()
        if not user:
            return error("unauthorized", 401)
        data = body()
        if limited("security:" + username):
            return error("rate_limited", 429)
        if not valid_password(data.get("new_password")):
            return error("password_too_short")
        if not verify_password(data.get("password"), user["password_hash"]):
            return error("invalid_credentials", 401)
        if user.get("totp") and not check_factor(user, data.get("code")):
            return error("invalid_code", 401)
        user["password_hash"] = hash_password(data["new_password"])
        save_users(users)
        remember = session.permanent
        revoke(username)
        return issue(username, user, remember)

    @app.post("/auth/security/revoke")
    def revoke_session():
        username, _, user = current()
        if not user:
            return error("unauthorized", 401)
        key = body().get("id")
        if not isinstance(key, str):
            return error("invalid_session")
        target = g.security["sessions"].get(key)
        if target and target["username"] == username and target.get("realm", "app") == realm():
            del g.security["sessions"][key]
            save()
        if digest(session["sid"]) == key:
            session.clear()
        return jsonify(ok=True)

    @app.post("/auth/recovery")
    def recover():
        if realm() != "admin":
            return error("forbidden_role", 403)
        data = body()
        token = data.get("key")
        expected = os.getenv("OILLOG_RECOVERY_HASH", "")
        expiry = os.getenv("OILLOG_RECOVERY_EXPIRES", "0")
        if limited("recovery:" + ip(), 20):
            return error("rate_limited", 429)
        if (not isinstance(token, str) or not expected or not expiry.isdigit() or time.time() >= int(expiry)
                or expected in g.security["used_recovery"] or not hmac.compare_digest(digest(token), expected)):
            return error("recovery_unavailable", 403)
        users = load_users()
        admins = sorted(name for name, user in users.items() if user.get("role") in ADMIN)
        if data.get("action") == "list":
            return jsonify(admins=admins)
        if data.get("action") != "reset":
            return error("invalid_action")
        username = str(data.get("username") or "").strip().lower()
        if not valid_password(data.get("password")):
            return error("password_too_short")
        if username not in admins:
            if admins or not username or len(username)>64 or username in users:
                return error("invalid_account")
            users[username] = {"name": username, "role": "developer", "createdAt": int(time.time()*1000)}
        # Consume the key before modifying the account; interruption fails closed.
        g.security["used_recovery"][expected] = int(time.time())
        revoke(username)
        user = users[username]
        user["password_hash"] = hash_password(data["password"])
        for field in ("totp", "last_totp_step", "recovery_codes"):
            user.pop(field, None)
        save_users(users)
        session.clear()
        return jsonify(ok=True)

    @app.post("/logout")
    @app.post("/auth/logout")
    def logout():
        _,data=vault()
        if data:
            username=session.get("user",{}).get("username") or data.get("active")
            if username:
                slot=data["slots"].pop(username,None)
                if slot:
                    g.security["sessions"].pop(slot,None)
            data["active"]=None
        for field in ("sid", "pending"):
            if session.get(field):
                g.security["sessions"].pop(digest(session[field]), None)
        save()
        session.clear()
        return jsonify(ok=True)

    return issue

