import os, tempfile, unittest, time, json
from pathlib import Path
import pyotp

ROOT = tempfile.TemporaryDirectory()
os.environ["OILLOG_DATA_DIR"] = ROOT.name
os.environ["DATA_DIR"] = ROOT.name
os.environ["AUTO_BACKUP"] = "0"
import server
import security

class AuthTest(unittest.TestCase):
    def setUp(self):
        server.app.testing = True
        for f in ("security_state.json", "users_auth.json"):
            Path(ROOT.name, f).unlink(missing_ok=True)
        self.client = server.app.test_client()
        self.key = "test-only-recovery-key"
        os.environ["OILLOG_RECOVERY_HASH"] = security.digest(self.key)
        os.environ["OILLOG_RECOVERY_EXPIRES"] = str(int(time.time()) + 3600)
        server._save_passwords({"owner":{"name":"Owner","role":"developer","password_hash":security.digest("oldpassword")},
                                "agent":{"name":"Agent","role":"agent","password_hash":security.digest("agentpass")}})
        Path(ROOT.name, "entries.json").write_text('[{"id":"preserved"}]')
    def post(self, path, **data):
        return self.client.post(path,json=data)
    def test_recovery_mfa_sessions(self):
        self.assertEqual(self.post("/admin/auth/recovery", action="list", key="wrong").status_code,403)
        r=self.post("/admin/auth/recovery",action="list",key=self.key)
        self.assertEqual(r.json["admins"],["owner"])
        r=self.post("/admin/auth/recovery",action="reset",key=self.key,username="owner",password="NewTestPassword123")
        self.assertEqual(r.status_code,200)
        self.assertEqual(self.post("/admin/auth/recovery",action="list",key=self.key).status_code,403)
        self.assertEqual(server._load_passwords()["agent"]["password_hash"],security.digest("agentpass"))
        self.assertEqual(json.loads(Path(ROOT.name,"entries.json").read_text()),[{"id":"preserved"}])
        self.assertEqual(self.post("/admin/auth/password",username="owner",password="oldpassword").status_code,401)
        r=self.post("/admin/auth/password",username="owner",password="NewTestPassword123",remember=True)
        self.assertEqual(r.status_code,200)
        self.assertIn("Expires=",r.headers["Set-Cookie"])
        r=self.post("/admin/auth/security/enroll",password="NewTestPassword123")
        self.assertEqual(r.status_code,200)
        self.assertTrue(r.json["qr"].startswith("data:image/png"))
        otp=pyotp.TOTP(r.json["seed"])
        code=otp.now()
        r=self.post("/admin/auth/security/confirm",code=code)
        self.assertEqual(r.status_code,200)
        self.assertIn("Expires=",r.headers["Set-Cookie"])
        codes=r.json["recovery_codes"]
        self.assertEqual(len(codes),10)
        self.assertNotIn(codes[0],Path(ROOT.name,"users_auth.json").read_text())
        self.post("/admin/logout")
        r=self.post("/admin/auth/password",username="owner",password="NewTestPassword123",remember=True)
        self.assertTrue(r.json["mfa_required"])
        self.assertEqual(self.client.get("/admin/api/users").status_code,401)
        self.assertEqual(self.post("/auth/mfa",code=codes[0]).status_code,401)
        self.assertEqual(self.post("/admin/auth/mfa",code=code).status_code,401)
        r=self.post("/admin/auth/mfa",code=codes[0])
        self.assertEqual(r.status_code,200)
        self.assertIn("Expires=",r.headers["Set-Cookie"])
        self.assertEqual(self.client.get("/admin/api/users").status_code,200)
        row=self.client.get("/admin/auth/security").json["sessions"][0]
        self.assertEqual(self.post("/admin/auth/security/revoke",id=row["id"]).status_code,200)
        self.assertEqual(self.client.get("/admin/api/users").status_code,401)
        self.post("/admin/auth/password",username="owner",password="NewTestPassword123")
        self.assertEqual(self.post("/admin/auth/mfa",code=codes[0]).status_code,401)
        self.assertEqual(self.post("/admin/auth/mfa",code=codes[1]).status_code,200)
    def test_admin_status_no_stale_cookie(self):
        self.assertFalse(self.client.get("/admin/auth/status").json["ok"])
        r = self.post("/admin/auth/password",username="owner",password="oldpassword")
        self.assertEqual(r.status_code,200)
        for path in ("/admin","/admin/auth/status","/admin/auth/status?fresh=123","/admin/api/users"):
            response = self.client.get(path)
            self.assertEqual(response.status_code,200)
            self.assertIn("no-store",response.headers["Cache-Control"])
            self.assertNotIn("Set-Cookie",response.headers)
            response.close()
        self.assertTrue(self.client.get("/admin/auth/status").json["ok"])
        self.post("/admin/logout")
        self.assertFalse(self.client.get("/admin/auth/status").json["ok"])
        self.assertEqual(self.client.get("/admin").status_code,302)
    def test_roles_and_limits(self):
        self.assertEqual(self.post("/admin/auth/password",username="agent",password="agentpass").status_code,403)
        self.assertEqual(self.post("/auth/password",username="agent",password="agentpass").status_code,200)
        self.assertTrue(server._load_passwords()["agent"]["password_hash"].startswith("scrypt:"))
        self.assertEqual(self.client.get("/api/users").status_code,403)
        for _ in range(8):
            self.assertEqual(self.post("/auth/password",username="fake",password="invalid").status_code,401)
        self.assertEqual(self.post("/auth/password",username="fake",password="invalid").status_code,429)
    def test_independent_account_realms(self):
        self.assertEqual(self.post("/auth/password",username="owner",password="oldpassword").status_code,403)
        r=self.post("/auth/password",username="agent",password="agentpass")
        self.assertEqual(r.status_code,200)
        self.assertIn("oillog_session=",r.headers["Set-Cookie"])
        self.assertEqual(self.client.get("/admin").status_code,302)
        self.assertEqual(self.client.get("/admin/api/users").status_code,401)
        r=self.post("/admin/auth/password",username="owner",password="oldpassword",remember=True)
        self.assertEqual(r.status_code,200)
        self.assertIn("oillog_admin_session=",r.headers["Set-Cookie"])
        self.assertIn("Path=/admin",r.headers["Set-Cookie"])
        self.assertEqual(self.client.get("/auth/status").json["user"]["username"],"agent")
        self.assertEqual(self.client.get("/admin/auth/status").json["user"]["username"],"owner")
        self.assertEqual(self.client.get("/admin/api/users").status_code,200)
        self.assertEqual(self.client.get("/api/users").status_code,403)
        self.assertEqual(self.client.get("/admin/api/sync").status_code,200)
        self.assertEqual(self.post("/admin/logout").status_code,200)
        self.assertEqual(self.client.get("/auth/status").json["user"]["username"],"agent")
        self.assertEqual(self.client.get("/admin").status_code,302)
        self.post("/admin/auth/password",username="owner",password="oldpassword")
        self.post("/logout")
        self.assertFalse(self.client.get("/auth/status").json["ok"])
        self.assertEqual(self.client.get("/admin/auth/status").json["user"]["username"],"owner")
        self.assertEqual(json.loads(Path(ROOT.name,"entries.json").read_text()),[{"id":"preserved"}])
    def test_remember_main_and_admin_independently(self):
        r=self.post("/auth/password",username="agent",password="agentpass",remember=True)
        self.assertIn("Expires=",r.headers["Set-Cookie"])
        cookie=self.client.get_cookie("oillog_session")
        self.assertTrue(cookie.secure and cookie.http_only)
        r=self.post("/admin/auth/password",username="owner",password="oldpassword",remember=False)
        self.assertNotIn("Expires=",r.headers["Set-Cookie"])
        self.assertEqual(self.client.get("/auth/status").json["user"]["username"],"agent")
        self.post("/admin/logout")
        r=self.post("/admin/auth/password",username="owner",password="oldpassword",remember=True)
        self.assertIn("Expires=",r.headers["Set-Cookie"])
        self.assertIn("Path=/admin",r.headers["Set-Cookie"])
        r=self.post("/admin/auth/security/password",password="oldpassword",new_password="NewTestPassword123")
        self.assertEqual(r.status_code,200)
        self.assertIn("Expires=",r.headers["Set-Cookie"])
        self.assertTrue(self.client.get("/auth/status").json["ok"])
    def test_cookie_copy_cannot_cross_realms(self):
        self.post("/admin/auth/password",username="owner",password="oldpassword")
        admin_cookie=self.client.get_cookie("oillog_admin_session",path="/admin").value
        self.client.set_cookie("oillog_session",admin_cookie)
        self.assertFalse(self.client.get("/auth/status").json["ok"])
        self.post("/auth/password",username="agent",password="agentpass")
        agent_cookie=self.client.get_cookie("oillog_session").value
        self.client.set_cookie("oillog_admin_session",agent_cookie,path="/admin")
        self.assertFalse(self.client.get("/admin/auth/status").json["ok"])
        self.assertEqual(self.client.get("/admin/api/users").status_code,401)
        self.assertTrue(self.client.get("/auth/status").json["ok"])
    def test_profile_and_legacy_session(self):
        self.post("/auth/password",username="agent",password="agentpass")
        statepath=Path(ROOT.name,"security_state.json")
        state=json.loads(statepath.read_text())
        for record in state["sessions"].values(): record.pop("realm",None)
        statepath.write_text(json.dumps(state))
        self.assertEqual(self.client.get("/auth/status").json["user"]["username"],"agent")
        self.assertEqual(self.post("/auth/profile",name="Updated Agent").status_code,200)
        self.assertEqual(self.client.get("/auth/status").json["user"]["first_name"],"Updated Agent")
        self.assertEqual(self.client.get("/admin").status_code,302)
    def test_business_validation_and_duplicate_confirmation(self):
        self.post("/auth/password",username="agent",password="agentpass")
        data={"id":"sample","date":"2026-01-01","unit":" 198 ","type":"T","unitOfValue":"mi","value":"123","addedBy":"spoof"}
        r=self.post("/api/entries",**data)
        self.assertEqual(r.status_code,201)
        self.assertEqual(r.json["unit"],"198")
        self.assertEqual(r.json["addedBy"],"Agent")
        self.assertEqual(self.post("/api/entries",**data).status_code,200)
        self.assertEqual(self.post("/api/entries",**{**data,"id":"dup"}).status_code,409)
        self.assertEqual(self.post("/api/entries",**{**data,"id":"dup","confirmDuplicate":True}).status_code,201)
        for attrs in [{"value":"NaN"},{"value":-1},{"value":2.5},{"type":"X"},{"date":"2099-01-01"},{"unit":""}]:
            self.assertEqual(self.post("/api/entries",**{**data,"id":"bad",**attrs}).status_code,400)
        r=self.client.put("/api/entries/sample",json={**data,"id":"changed","value":124})
        self.assertEqual(r.status_code,200)
        self.assertEqual(r.json["id"],"sample")
        self.assertEqual(self.client.get("/api/backups").status_code,403)
        self.assertEqual(self.client.get("/auth/security").status_code,200)
        # Activity beyond the former API limit is still visible.
        server._write_json("activity.json",[{"id":str(i),"timestamp":i} for i in range(501)])
        self.assertEqual(len(self.client.get("/api/activity").json),501)
        server._write_json("activity.json",[])
    def test_notifications_are_separate_from_activity(self):
        self.assertEqual(self.client.get("/api/notifications").status_code, 401)
        self.post("/auth/password", username="agent", password="agentpass")
        server._write_json("activity.json",[{"id":"event","timestamp":1,"description":"Synthetic event"}])
        response=self.client.get("/api/notifications")
        self.assertEqual(response.status_code,200)
        self.assertEqual([r["id"] for r in response.json],["security-2fa"])
        self.assertEqual(len(server.load_activity()),1)

    def test_remembered_account_picker_isolated_and_revocable(self):
        users=server._load_passwords()
        users["second"]={"name":"Second","role":"agent","password_hash":security.hash_password("second-password")}
        server._save_passwords(users)
        r=self.post("/auth/password",username="agent",password="agentpass",remember=True)
        self.assertEqual(r.status_code,200)
        vault=[v for v in r.headers.getlist("Set-Cookie") if v.startswith("oillog_accounts=")][0]
        self.assertIn("HttpOnly",vault);self.assertIn("Secure",vault);self.assertIn("SameSite=Strict",vault)
        self.assertEqual(self.post("/auth/accounts/leave").status_code,200)
        self.assertFalse(self.client.get("/auth/status").json["ok"])
        self.assertEqual(self.post("/auth/password",username="second",password="second-password",remember=True).status_code,200)
        self.assertEqual(self.post("/auth/accounts/leave").status_code,200)
        self.assertEqual({r["username"] for r in self.client.get("/auth/accounts").json["accounts"]},{"agent","second"})
        self.assertEqual(self.post("/auth/accounts/choose",username="agent").status_code,200)
        self.assertEqual(self.client.get("/auth/status").json["user"]["username"],"agent")
        self.assertEqual(self.post("/auth/accounts/leave").status_code,200)
        self.assertEqual(self.post("/auth/accounts/choose",username="second").status_code,200)
        self.assertEqual(self.client.get("/auth/status").json["user"]["username"],"second")
        self.assertEqual(self.post("/logout").status_code,200)
        self.assertEqual(self.post("/auth/accounts/choose",username="second").status_code,401)
        self.assertEqual(self.post("/auth/accounts/choose",username="agent").status_code,200)
        self.assertEqual(self.client.get("/admin/auth/accounts").status_code,403)
        outsider=server.app.test_client()
        self.assertEqual(outsider.post("/auth/accounts/choose",json={"username":"agent"}).status_code,401)
        self.post("/auth/accounts/forget",username="agent")
        self.assertFalse(self.client.get("/auth/status").json["ok"])
        self.assertEqual(self.post("/auth/accounts/choose",username="agent").status_code,401)

    def test_picker_requires_live_matching_session_and_mfa(self):
        users=server._load_passwords()
        # Enroll using normal flow, then authenticate through MFA before saving.
        self.post("/auth/password",username="agent",password="agentpass",remember=True)
        r=self.post("/auth/security/enroll",password="agentpass")
        self.assertEqual(r.status_code,200)
        seed=r.json["seed"]
        r=self.post("/auth/security/confirm",code=pyotp.TOTP(seed).now())
        self.assertEqual(r.status_code,200)
        self.assertEqual(self.post("/auth/accounts/leave").status_code,200)
        self.assertEqual(self.post("/auth/accounts/choose",username="agent").status_code,200)
        self.assertEqual(self.post("/auth/accounts/leave").status_code,200)
        users=server._load_passwords()
        users["agent"]["password_hash"]=security.hash_password("replacement-password")
        server._save_passwords(users)
        self.assertEqual(self.client.get("/auth/accounts").json["accounts"],[])
        self.assertEqual(self.post("/auth/accounts/choose",username="agent").status_code,401)
        r=self.post("/auth/password",username="agent",password="replacement-password",remember=True)
        self.assertTrue(r.json["mfa_required"])
        self.assertEqual(self.client.get("/auth/accounts").json["accounts"],[])

    def test_resume_remembered_session_without_active_cookie(self):
        self.assertEqual(self.post("/auth/password",username="agent",password="agentpass",remember=True).status_code,200)
        cookie=self.client.get_cookie("oillog_accounts",path="/auth")
        self.assertIsNotNone(cookie)
        expiry=self.client.get("/auth/accounts").json["accounts"][0]["expires"]
        self.client.delete_cookie("oillog_session")
        self.assertFalse(self.client.get("/auth/status").json["ok"])
        r=self.post("/auth/accounts/resume")
        self.assertTrue(r.json["ok"])
        self.assertTrue(r.json["remembered"])
        self.assertEqual(r.json["user"]["username"],"agent")
        self.assertEqual(self.client.get("/auth/accounts").json["accounts"][0]["expires"],expiry)
        # Explicit chooser stays on the chooser after refresh.
        self.assertEqual(self.post("/auth/accounts/leave").status_code,200)
        self.assertFalse(self.post("/auth/accounts/resume").json["ok"])
        self.assertEqual(self.post("/auth/accounts/choose",username="agent").status_code,200)
        self.assertEqual(self.post("/auth/logout").status_code,200)
        self.assertFalse(self.post("/auth/accounts/resume").json["ok"])
        self.assertEqual(self.client.get("/auth/accounts").json["accounts"],[])

    def test_remembered_repair_mfa_refresh_and_revocation(self):
        self.post("/auth/password",username="agent",password="agentpass",remember=True)
        r=self.post("/auth/security/enroll",password="agentpass")
        self.client.delete_cookie("oillog_accounts",path="/auth")
        r=self.post("/auth/security/confirm",code=pyotp.TOTP(r.json["seed"]).now())
        self.assertEqual(r.status_code,200)
        self.assertIsNotNone(self.client.get_cookie("oillog_accounts",path="/auth"))
        recovery=r.json["recovery_codes"][0]
        self.client.delete_cookie("oillog_session")
        self.assertTrue(self.post("/auth/accounts/resume").json["ok"])
        self.post("/auth/accounts/leave")
        self.assertFalse(self.post("/auth/accounts/resume").json["ok"])
        self.assertTrue(self.post("/auth/password",username="agent",password="agentpass",remember=True).json["mfa_required"])
        r=self.post("/auth/accounts/resume")
        self.assertTrue(r.json["mfa_required"])
        self.assertFalse(r.json["ok"])
        self.assertEqual(self.client.get("/api/sync").status_code,401)
        self.assertEqual(self.post("/auth/mfa",code=recovery).status_code,200)
        self.client.delete_cookie("oillog_session")
        self.assertTrue(self.post("/auth/accounts/resume").json["ok"])
        active=next(row for row in self.client.get("/auth/security").json["sessions"] if row["current"])
        self.post("/auth/security/revoke",id=active["id"])
        self.assertFalse(self.post("/auth/accounts/resume").json["ok"])
        self.assertEqual(self.post("/auth/accounts/choose",username="agent").status_code,401)

    def test_resume_respects_nonremembered_and_expiry(self):
        self.post("/auth/password",username="agent",password="agentpass",remember=False)
        self.client.delete_cookie("oillog_session")
        self.assertFalse(self.post("/auth/accounts/resume").json["ok"])
        self.post("/auth/password",username="agent",password="agentpass",remember=True)
        # More than 60 successful selections do not consume the failed-attempt limit.
        for _ in range(65):
            self.assertEqual(self.post("/auth/accounts/choose",username="agent").status_code,200)
        statepath=Path(ROOT.name,"security_state.json")
        state=json.loads(statepath.read_text())
        for row in state["sessions"].values():row["expires"]=time.time()-1
        statepath.write_text(json.dumps(state))
        self.client.delete_cookie("oillog_session")
        self.assertFalse(self.post("/auth/accounts/resume").json["ok"])
        self.assertEqual(self.post("/auth/accounts/choose",username="agent").status_code,401)
        self.assertEqual(self.post("/admin/auth/accounts/resume").status_code,403)

    def test_stale_tab_cannot_write_as_a_different_account(self):
        self.post("/auth/password",username="agent",password="agentpass",remember=True)
        result=self.client.post("/api/entries",json={"id":"wrong-user"},headers={"X-OILLOG-Account":"other-agent"})
        self.assertEqual(result.status_code,409)
        self.assertEqual(result.json["error"],"account_changed")
        self.assertEqual(self.client.get("/api/sync",headers={"X-OILLOG-Account":"agent"}).status_code,200)

    def test_explicit_forget_blocks_resume_even_when_active_cookie_missing(self):
        self.post("/auth/password",username="agent",password="agentpass",remember=True)
        self.client.delete_cookie("oillog_session")
        self.assertEqual(self.post("/auth/logout").status_code,200)
        self.assertFalse(self.post("/auth/accounts/resume").json["ok"])
        self.assertEqual(self.post("/auth/accounts/choose",username="agent").status_code,401)

    def test_resume_repairs_missing_vault_and_isolates_devices(self):
        self.post("/auth/password",username="agent",password="agentpass",remember=True)
        self.client.delete_cookie("oillog_accounts",path="/auth")
        r=self.post("/auth/accounts/resume")
        self.assertTrue(r.json["ok"])
        self.assertIsNotNone(self.client.get_cookie("oillog_accounts",path="/auth"))
        outsider=server.app.test_client()
        self.assertFalse(outsider.post("/auth/accounts/resume").json["ok"])
        self.post("/auth/accounts/leave")
        self.assertFalse(self.post("/auth/accounts/resume").json["ok"])
        self.assertEqual(self.post("/auth/accounts/choose",username="agent").status_code,200)

    def test_csrf_and_bootstrap(self):
        self.assertEqual(self.client.post("/admin/auth/recovery",json={"action":"list","key":self.key},headers={"Origin":"https://evil.example"}).status_code,403)
        server._save_passwords({"agent":server._load_passwords()["agent"]})
        self.assertEqual(self.post("/admin/auth/recovery",action="reset",key=self.key,username="agent",password="NewTestPassword123").status_code,400)
        self.assertEqual(self.post("/admin/auth/recovery",action="reset",key=self.key,username="owner",password="NewTestPassword123").status_code,200)
        self.assertEqual(server._load_passwords()["owner"]["role"],"developer")
    def test_plan_lifecycle_and_reading_preservation(self):
        from datetime import datetime, timedelta
        from zoneinfo import ZoneInfo
        server.save_entries([{"id":"known","unit":"A1","type":"T","date":"2025-01-01","value":"150","unitOfValue":"mi","createdAt":1}])
        server.save_units({"T_A1":{"currentValue":250,"updatedAt":1,"legacy":"preserved"}})
        uri="/api/maintenance/plan"
        today=datetime.now(ZoneInfo("America/Chicago")).date()
        planned=(today+timedelta(days=2)).isoformat()
        self.assertEqual(self.post(uri,type="T",unit="A1",date=planned).status_code,401)
        self.assertEqual(self.post("/auth/password",username="agent",password="agentpass").status_code,200)
        self.assertEqual(self.post(uri,type="T",unit="other",date=planned).status_code,404)
        self.assertEqual(self.post(uri,type="T",unit="A1",date="invalid").status_code,400)
        r=self.post(uri,type="T",unit="a1",date=planned,note="Shop appointment")
        self.assertEqual(r.status_code,200)
        self.assertEqual(r.json["key"],"T_A1")
        self.assertEqual(r.json["profile"]["maintenancePlan"]["date"],planned)
        self.assertEqual(self.post("/api/units/T_a1",currentValue=400).status_code,200)
        profile=self.client.get("/api/sync").json["units"]["T_A1"]
        self.assertEqual(profile["currentValue"],400)
        self.assertEqual(profile["maintenancePlan"]["note"],"Shop appointment")
        self.assertEqual(profile["legacy"],"preserved")
        self.assertEqual(self.post(uri,type="T",unit="A1",cancel=True).status_code,200)
        self.assertNotIn("maintenancePlan",server.load_units()["T_A1"])
        self.assertEqual(server.load_entries()[0]["id"],"known")
        self.assertTrue(any(r.get("action")=="maintenance_cancelled" for r in server.load_activity()))


if __name__ == "__main__":
    unittest.main()

