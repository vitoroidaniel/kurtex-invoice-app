import io
import json
import tempfile
import unittest
import zipfile
from pathlib import Path
from unittest.mock import patch
from cryptography.fernet import Fernet

class BackupTest(unittest.TestCase):
    def test_isolated_encrypted_snapshot(self):
        import backup
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            directory=root/'backups';directory.mkdir()
            (root/'entries.json').write_text('[{"id":"test"}]')
            (root/'users_auth.json').write_text('{"agent":{"password_hash":"test-only"}}')
            (root/'users.json').write_text('{"unrelated":"excluded"}')
            (root/'.session-key').write_text('test-only-key')
            key=Fernet.generate_key()
            with patch.multiple(backup,OILLOG_DATA_DIR=root,BACKUP_DIR=directory,BACKUP_OFFLOAD_ENABLED=True,
                                BACKUP_OFFLOAD_AUTO=True,BACKUP_OFFLOAD_BUCKET='test',BACKUP_ENCRYPTION_KEY=key.decode()):
                captured={}
                class Bucket:
                    def put_object(self,**kw):captured.update(kw)
                    def head_object(self,**kw):return {'ContentLength':len(captured['Body']),'Metadata':captured['Metadata']}
                with patch.object(backup,'_s3_client',return_value=Bucket()):
                    result=backup.create_backup(label='test/unsafe')
                self.assertIn('offloaded_to',result)
                self.assertNotIn('users.json',result['files'])
                self.assertNotIn(b'test-only-key',captured['Body'])
                decrypted=Fernet(key).decrypt(captured['Body'])
                with zipfile.ZipFile(io.BytesIO(decrypted)) as zf:
                    self.assertEqual(json.loads(zf.read('entries.json')),[{'id':'test'}])
                    self.assertIn('manifest.json',zf.namelist())
                    self.assertIn('.session-key',zf.namelist())
                    self.assertNotIn('users.json',zf.namelist())
                self.assertEqual((directory/result['name']).stat().st_mode&0o777,0o600)
                (root/'entries.json').write_text('[]')
                self.assertEqual(backup.restore_backup(result['name']),['entries.json'])
                self.assertEqual(json.loads((root/'entries.json').read_text()),[{'id':'test'}])
    def test_offload_refuses_no_key_or_legacy_archive(self):
        import backup
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            with zipfile.ZipFile(root/'legacy.zip','w') as zf:zf.writestr('users.json','{}')
            with patch.multiple(backup,BACKUP_DIR=root,BACKUP_OFFLOAD_ENABLED=True,BACKUP_OFFLOAD_BUCKET='test',BACKUP_ENCRYPTION_KEY=Fernet.generate_key().decode()),patch.object(backup,'_s3_client') as client:
                self.assertIsNone(backup.offload_backup('legacy.zip'))
                client.assert_not_called()
