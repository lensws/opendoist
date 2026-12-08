import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location('updater', Path(__file__).with_name('updater.py'))
updater = importlib.util.module_from_spec(spec)
spec.loader.exec_module(updater)

class UpdaterTests(unittest.TestCase):
    def test_strict_tags_and_requests(self):
        for tag in ['main', 'v1.2.3;id', '../a', 'v01.2.3', 'v1.2.3-beta', 1]:
            with self.assertRaises(ValueError):
                updater.version(tag)
        self.assertGreater(updater.version('v1.10.0'), updater.version('v1.9.9'))
        with tempfile.TemporaryDirectory() as d:
            request=Path(d)/'request.json'
            request.write_text('{"tag":"v1.2.3","command":"id"}')
            with self.assertRaises(ValueError): updater.read_request(request)
            request.unlink(); request.symlink_to(Path(d)/'secret')
            with self.assertRaises(OSError): updater.read_request(request)

    def scenario(self, fail=None):
        with tempfile.TemporaryDirectory() as d:
            root=Path(d); (root/'source').mkdir();(root/'updates').mkdir()
            (root/'source'/'package.json').write_text('{"version":"0.1.0"}')
            calls=[]
            def run(args,cwd=None,timeout=None):
                calls.append(args)
                if 'status' in args: return ''
                if 'rev-parse' in args: return 'b'*40
                if 'ps' in args: return 'container'
                if 'inspect' in args: return 'old-image' if '{{.Image}}' in args else 'image-tag'
                if 'cp' in args: Path(args[-1]).write_text('backup')
                if fail=='backup' and 'server/backup.js' in args: raise RuntimeError()
                if fail=='health' and any('fetch(' in a for a in args): raise RuntimeError()
                if '-p' in args: return '0.2.0'
                return ''
            with patch.object(updater,'run',side_effect=run),patch.object(updater,'resolve_release',return_value='a'*40):
                result=updater.update(root,'v0.2.0')
            status=json.loads((root/'updates'/'status.json').read_text())
            return calls,result,status

    def test_backup_before_activation(self):
        calls,ok,status=self.scenario()
        self.assertTrue(ok);self.assertEqual(status['state'],'success')
        backup=next(i for i,c in enumerate(calls) if 'server/backup.js' in c)
        activation=next(i for i,c in enumerate(calls) if 'up' in c)
        self.assertLess(backup,activation)

    def test_backup_failure_keeps_old_container(self):
        calls,ok,status=self.scenario('backup')
        self.assertFalse(ok);self.assertEqual(status['state'],'failed')
        self.assertFalse(any('up' in c for c in calls))
        self.assertIn(['git','checkout','--detach','b'*40],calls)

    def test_bad_health_rolls_back_code_and_image(self):
        calls,ok,status=self.scenario('health')
        self.assertFalse(ok);self.assertEqual(status['state'],'rolled_back')
        self.assertEqual(len([c for c in calls if 'up' in c]),2)
        self.assertIn(['docker','image','tag','old-image','image-tag'],calls)

    def test_release_requires_matching_stable_tag_and_main_ci(self):
        with patch.object(updater,'github',return_value={'tag_name':'v9.0.0','prerelease':False}):
            with self.assertRaises(ValueError):updater.resolve_release(Path('/tmp'),'v0.2.0')
        def git(args,cwd=None):
            if 'rev-parse' in args:return 'a'*40
            return ''
        with patch.object(updater,'run',side_effect=git),patch.object(updater,'github',side_effect=[{'tag_name':'v0.2.0'}, {'workflow_runs':[]}]):
            with self.assertRaises(ValueError):updater.resolve_release(Path('/tmp'),'v0.2.0')

if __name__=='__main__':unittest.main()
