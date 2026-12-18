import json
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch
import business_store

class BusinessStoreTest(unittest.TestCase):
    def test_migration_and_backup_restore(self):
        import backup
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            backups=root/"backups";backups.mkdir()
            original={"entries.json":[{"id":"same","unit":"x","type":"T","date":"2026-01-01","value":"3"},{"id":"same","unit":"x","extra":"preserve duplicate"}],
                      "activity.json":[{"id":"a","timestamp":1}],"units.json":{"T_x":{"currentValue":8}},"settings.json":{"T":15000,"R":500}}
            for name,value in original.items():
                (root/name).write_text(json.dumps(value))
            (root/"users_auth.json").write_text('{"test":{"password_hash":"synthetic"}}')
            before=(root/"users_auth.json").read_bytes()
            business_store.migrate(root)
            for name,value in original.items():
                self.assertEqual(business_store.read(root,name),value)
                self.assertEqual(json.loads((root/name).read_text()),value)
            self.assertEqual((root/"users_auth.json").read_bytes(),before)
            with patch.multiple(backup,OILLOG_DATA_DIR=root,BACKUP_DIR=backups,BACKUP_OFFLOAD_ENABLED=False):
                snap=backup.create_backup("sqlite_test")
                self.assertIsNotNone(snap)
                self.assertIn(business_store.DB_NAME,snap["files"])
                self.assertTrue(backup.verify_backup(snap["name"])["sqlite"])
                business_store.write_all(root,{"entries.json":[],"units.json":{}})
                self.assertEqual(business_store.read(root,"entries.json"),[])
                backup.restore_backup(snap["name"])
                for name,value in original.items():
                    self.assertEqual(business_store.read(root,name),value)
                self.assertEqual((root/"users_auth.json").read_bytes(),before)
            # A restart must not re-import stale JSON.
            business_store.write_all(root,{"entries.json":[{"id":"new"}]})
            business_store.migrate(root)
            self.assertEqual(business_store.read(root,"entries.json"),[{"id":"new"}])
    def test_fails_closed_on_invalid_legacy(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp);(root/"entries.json").write_text("{broken")
            with self.assertRaises(ValueError):business_store.migrate(root)
            self.assertFalse(business_store.active(root))
            self.assertEqual((root/"entries.json").read_text(),"{broken")
