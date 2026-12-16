"""Supply unpublished GitHub metadata to the old updater on the CI runner only."""
import importlib.util
import sys
from pathlib import Path

helper, root, tag, sha = sys.argv[1:]
spec = importlib.util.spec_from_file_location('updater', helper)
updater = importlib.util.module_from_spec(spec)
spec.loader.exec_module(updater)

def github(path):
    if path == '/releases/latest':
        return dict(tag_name=tag, draft=False, prerelease=False)
    if path == f'/actions/runs?head_sha={sha}&branch=main&status=success&per_page=100':
        return {'workflow_runs': [dict(path='.github/workflows/ci-deploy.yml',
                                       head_sha=sha, head_branch='main',
                                       event='push', conclusion='success')]}
    raise ValueError('Unexpected GitHub request')

updater.REPO = str(Path(root).parent / 'candidate.git')
updater.github = github
updater.main(Path(root))
