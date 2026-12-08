#!/usr/bin/env python3
"""Root-owned, fixed-repository updater. The web app can request only a release tag."""
import datetime
import fcntl
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import urllib.request

REPO = 'https://github.com/lensws/opendoist.git'
API = 'https://api.github.com/repos/lensws/opendoist'
TAG = re.compile(r'^v(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$')
BUSY = {'checking', 'building', 'backup', 'installing'}

def version(tag):
    if not isinstance(tag, str) or len(tag) > 40 or not TAG.fullmatch(tag):
        raise ValueError('Invalid release tag')
    return tuple(map(int, tag[1:].split('.')))

def run(args, cwd=None, timeout=600):
    # Never print command output: Compose may interpolate installation credentials.
    return subprocess.run(args, cwd=cwd, check=True, stdout=subprocess.PIPE,
                          stderr=subprocess.PIPE, text=True, timeout=timeout).stdout.strip()

def github(path):
    req = urllib.request.Request(API + path, headers={'Accept': 'application/vnd.github+json', 'User-Agent': 'OpenDoist-Updater'})
    with urllib.request.urlopen(req, timeout=30) as response:
        data = response.read(1000001)
    if len(data) > 1000000:
        raise ValueError('Oversized response')
    return json.loads(data)

def atomic_status(directory, state, tag=None):
    data = {'protocol': 1, 'state': state, 'tag': tag, 'updatedAt': datetime.datetime.now(datetime.timezone.utc).isoformat()}
    # Exclusive random file: never open an app-controlled path as root.
    fd, temp = tempfile.mkstemp(prefix='.status-', dir=directory)
    with os.fdopen(fd, 'w') as stream:
        json.dump(data, stream)
    os.chmod(temp, 0o644)
    os.replace(temp, directory / 'status.json')

def read_request(path):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd) as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > 512:
            raise ValueError('Invalid request file')
        data = json.loads(stream.read(513))
    if not isinstance(data, dict) or set(data) != {'tag'}:
        raise ValueError('Invalid request')
    version(data['tag'])
    return data['tag']

def resolve_release(source, tag):
    version(tag)
    release = github('/releases/latest')
    if release.get('tag_name') != tag or release.get('draft') or release.get('prerelease'):
        raise ValueError('Not the latest stable release')
    # The request cannot change remote URLs, paths, git refs, or shell arguments.
    run(['git', 'fetch', '--no-tags', REPO, 'refs/tags/' + tag], source)
    sha = run(['git', 'rev-parse', 'FETCH_HEAD^{commit}'], source)
    if not re.fullmatch('[a-f0-9]{40}', sha):
        raise ValueError('Invalid commit')
    run(['git', 'fetch', '--no-tags', REPO, 'refs/heads/main'], source)
    run(['git', 'merge-base', '--is-ancestor', sha, 'FETCH_HEAD'], source)
    runs = github('/actions/runs?head_sha=' + sha + '&branch=main&status=success&per_page=100')['workflow_runs']
    if not any(r.get('path') == '.github/workflows/ci-deploy.yml' and r.get('head_sha') == sha
               and r.get('head_branch') == 'main' and r.get('event') in ('push', 'workflow_dispatch')
               and r.get('conclusion') == 'success' for r in runs):
        raise ValueError('Release has no successful main CI')
    package = json.loads(run(['git', 'show', sha + ':package.json'], source))
    if 'v' + package['version'] != tag:
        raise ValueError('Release version mismatch')
    return sha

def update(root, tag):
    source, mailbox = root / 'source', root / 'updates'
    compose = ['docker', 'compose', '--project-directory', str(root), '--env-file', str(root / '.env'),
               '-f', str(root / 'compose.yaml'), '-f', str(root / 'updater.compose.yaml')]
    def dc(*args, timeout=600):
        return run(compose + list(args), timeout=timeout)
    atomic_status(mailbox, 'checking', tag)
    # Refuse local modifications, including new files, before checkout/build.
    if run(['git', 'status', '--porcelain'], source):
        raise ValueError('Dirty source tree')
    previous = run(['git', 'rev-parse', 'HEAD'], source)
    current = json.loads((source / 'package.json').read_text())['version']
    if version(tag) <= version('v' + current):
        raise ValueError('Not a newer version')
    sha = resolve_release(source, tag)
    container = dc('ps', '-q', 'opendoist')
    if not container:
        raise ValueError('Application not running')
    old_image = run(['docker', 'inspect', '--format', '{{.Image}}', container])
    image_tag = run(['docker', 'inspect', '--format', '{{.Config.Image}}', container])
    activation = False
    try:
        run(['git', 'checkout', '--detach', sha], source)
        atomic_status(mailbox, 'building', tag)
        dc('build', 'opendoist', timeout=1200)
        atomic_status(mailbox, 'backup', tag)
        backups = root / 'backups'
        backups.mkdir(mode=0o700, exist_ok=True)
        name = 'release-' + datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%dT%H%M%SZ') + '-' + sha[:12] + '.sqlite'
        dc('exec', '-T', 'opendoist', 'node', 'server/backup.js', '/app/data/' + name)
        dc('cp', 'opendoist:/app/data/' + name, str(backups / name))
        os.chmod(backups / name, 0o600)
        (backups / (name + '.previous-sha')).write_text(previous + '\n')
        dc('exec', '-T', 'opendoist', 'rm', '--', '/app/data/' + name)
        atomic_status(mailbox, 'installing', tag)
        activation = True
        dc('up', '-d', '--no-build', '--wait', '--wait-timeout', '180', 'opendoist')
        dc('exec', '-T', 'opendoist', 'node', '-e', "fetch('http://127.0.0.1:3000/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))")
        installed = dc('exec', '-T', 'opendoist', 'node', '-p', "require('./package.json').version")
        if 'v' + installed != tag:
            raise ValueError('Wrong running version')
        atomic_status(mailbox, 'success', tag)
    except Exception:
        try:
            run(['git', 'checkout', '--detach', previous], source)
            run(['docker', 'image', 'tag', old_image, image_tag])
            if activation:
                dc('up', '-d', '--no-build', '--wait', '--wait-timeout', '180', 'opendoist')
            atomic_status(mailbox, 'rolled_back' if activation else 'failed', tag)
        except Exception:
            atomic_status(mailbox, 'rollback_failed', tag)
        return False
    try:
        cutoff = datetime.datetime.now().timestamp() - 30 * 86400
        for file in backups.iterdir():
            if re.fullmatch(r'release-\d{8}T\d{6}Z-[a-f0-9]{12}\.sqlite(?:\.previous-sha)?', file.name) and not file.name.startswith(name) and file.lstat().st_mtime < cutoff:
                try:
                    file.unlink()
                except OSError:
                    pass  # Cleanup cannot turn a successful release into a rollback.
    except OSError:
        pass  # Cleanup cannot roll back a healthy release.
    return True

def main(root):
    if os.geteuid() != 0 or not re.fullmatch(r'/[a-zA-Z0-9/_-]+', str(root)):
        raise ValueError('Invalid installation')
    if root.is_symlink() or root.stat().st_uid != 0 or not (root / '.opendoist-installer').is_file():
        raise ValueError('Installer-managed directory required')
    for name in ('source', 'updates', 'backups', 'compose.yaml', 'updater.compose.yaml', '.env', '.install.lock'):
        if (root / name).is_symlink():
            raise ValueError('Unexpected symlink')
    with (root / '.install.lock').open('a') as lock:
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            return
        mailbox, tag = root / 'updates', None
        request = mailbox / 'request.json'
        if not request.exists() and not request.is_symlink():
            # Recover a killed updater to an explicit failure, never silently retry installation.
            previous = json.loads((mailbox / 'status.json').read_text())
            atomic_status(mailbox, 'failed' if previous.get('state') in BUSY else previous.get('state', 'idle'), previous.get('tag'))
            return
        try:
            tag = read_request(request)
            request.unlink()
            update(root, tag)
        except Exception:
            try:
                request.unlink(missing_ok=True)
            except OSError:
                pass
            atomic_status(mailbox, 'failed', tag)

if __name__ == '__main__':
    try:
        if len(sys.argv) != 2:
            raise ValueError('Installation path required')
        main(Path(sys.argv[1]))
    except Exception:
        print('Updater failed; check installation and service permissions.', file=sys.stderr)
        sys.exit(1)
