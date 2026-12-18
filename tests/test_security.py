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
        self.assertEqual(self.post("/auth/recovery", action="list", key="wrong").status_code,403)
        r=self.post("/auth/recovery",action="list",key=self.key)
        self.assertEqual(r.json["admins"],["owner"])
        r=self.post("/auth/recovery",action="reset",key=self.key,username="owner",password="NewTestPassword123")
        self.assertEqual(r.status_code,200)
        self.assertEqual(self.post("/auth/recovery",action="list",key=self.key).status_code,403)
        self.assertEqual(server._load_passwords()["agent"]["password_hash"],security.digest("agentpass"))
        self.assertEqual(json.loads(Path(ROOT.name,"entries.json").read_text()),[{"id":"preserved"}])
        self.assertEqual(self.post("/auth/password-admin",username="owner",password="oldpassword").status_code,401)
        r=self.post("/auth/password-admin",username="owner",password="NewTestPassword123",remember=True)
        self.assertEqual(r.status_code,200)
        self.assertIn("Expires=",r.headers["Set-Cookie"])
        r=self.post("/auth/security/enroll",password="NewTestPassword123")
        self.assertEqual(r.status_code,200)
        self.assertTrue(r.json["qr"].startswith("data:image/png"))
        otp=pyotp.TOTP(r.json["seed"])
        code=otp.now()
        r=self.post("/auth/security/confirm",code=code)
        self.assertEqual(r.status_code,200)
        codes=r.json["recovery_codes"]
        self.assertEqual(len(codes),10)
        self.assertNotIn(codes[0],Path(ROOT.name,"users_auth.json").read_text())
        self.post("/logout")
        r=self.post("/auth/password",username="owner",password="NewTestPassword123")
        self.assertTrue(r.json["mfa_required"])
        self.assertEqual(self.client.get("/api/users").status_code,401)
        self.assertEqual(self.post("/auth/mfa",code=code).status_code,401)
        self.assertEqual(self.post("/auth/mfa",code=codes[0]).status_code,200)
        self.assertEqual(self.client.get("/api/users").status_code,200)
        row=self.client.get("/auth/security").json["sessions"][0]
        self.assertEqual(self.post("/auth/security/revoke",id=row["id"]).status_code,200)
        self.assertEqual(self.client.get("/api/users").status_code,401)
        self.post("/auth/password-admin",username="owner",password="NewTestPassword123")
        self.assertEqual(self.post("/auth/mfa",code=codes[0]).status_code,401)
        self.assertEqual(self.post("/auth/mfa",code=codes[1]).status_code,200)
    def test_admin_status_no_stale_cookie(self):
        self.assertFalse(self.client.get("/auth/status").json["ok"])
        r = self.post("/auth/password-admin",username="owner",password="oldpassword")
        self.assertEqual(r.status_code,200)
        for path in ("/admin","/auth/status","/auth/status?fresh=123","/api/users"):
            response = self.client.get(path)
            self.assertEqual(response.status_code,200)
            self.assertIn("no-store",response.headers["Cache-Control"])
            self.assertNotIn("Set-Cookie",response.headers)
            response.close()
        self.assertTrue(self.client.get("/auth/status").json["ok"])
        self.post("/logout")
        self.assertFalse(self.client.get("/auth/status").json["ok"])
        self.assertEqual(self.client.get("/admin").status_code,302)
    def test_roles_and_limits(self):
        self.assertEqual(self.post("/auth/password-admin",username="agent",password="agentpass").status_code,403)
        self.assertEqual(self.post("/auth/password",username="agent",password="agentpass").status_code,200)
        self.assertTrue(server._load_passwords()["agent"]["password_hash"].startswith("scrypt:"))
        self.assertEqual(self.client.get("/api/users").status_code,403)
        for _ in range(8):
            self.assertEqual(self.post("/auth/password",username="fake",password="invalid").status_code,401)
        self.assertEqual(self.post("/auth/password",username="fake",password="invalid").status_code,429)
    def test_csrf_and_bootstrap(self):
        self.assertEqual(self.client.post("/auth/recovery",json={"action":"list","key":self.key},headers={"Origin":"https://evil.example"}).status_code,403)
        server._save_passwords({"agent":server._load_passwords()["agent"]})
        self.assertEqual(self.post("/auth/recovery",action="reset",key=self.key,username="agent",password="NewTestPassword123").status_code,400)
        self.assertEqual(self.post("/auth/recovery",action="reset",key=self.key,username="owner",password="NewTestPassword123").status_code,200)
        self.assertEqual(server._load_passwords()["owner"]["role"],"developer")
if __name__ == "__main__":
    unittest.main()

