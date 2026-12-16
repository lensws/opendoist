#!/usr/bin/env bash
# Run only on a disposable GitHub-hosted VM. No deployment credentials.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${UPGRADE_RUNNER:-} == github-hosted ]] || exit 64
[[ $(git rev-parse HEAD) == "$GITHUB_SHA" ]]
target=v$(node -p "require('./package.json').version")
previous=$(curl -fsS --retry 3 https://api.github.com/repos/lensws/opendoist/releases/latest |
  node -p "JSON.parse(require('fs').readFileSync(0,'utf8')).tag_name")
for tag in "$target" "$previous"; do
  [[ $tag =~ ^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || exit 65
done
if [[ $previous == "$target" ]]; then
  echo "$target is already published. No new release to test."
  exit 0
fi
[[ $(printf '%s\n' "$previous" "$target" | sort -V | tail -1) == "$target" ]] || exit 65
old_sha=$(git rev-parse "refs/tags/$previous^{commit}")
git merge-base --is-ancestor "$old_sha" "$GITHUB_SHA"
echo "Testing $previous ($old_sha) -> $target ($GITHUB_SHA)"
work=$(mktemp -d /tmp/od-upgrade-XXXXXXXX)
root=$work/instance
identity=$(printf '%s' "$root" | sha256sum | cut -c1-12)
service=opendoist-updater-$identity
dc() { sudo docker compose --project-directory "$root" --env-file "$root/.env" -f "$root/compose.yaml" -f "$root/updater.compose.yaml" "$@"; }
cleanup() {
  set +e
  sudo systemctl disable --now "$service.timer"
  sudo systemctl stop "$service.service"
  sudo rm -f "/etc/systemd/system/$service.timer" "/etc/systemd/system/$service.service"
  sudo rm -rf "/etc/systemd/system/$service.service.d" "/usr/local/lib/$service"
  sudo systemctl daemon-reload
  if sudo test -f "$root/updater.compose.yaml"; then dc down -v; fi
  sudo rm -rf "$work"
}
trap cleanup EXIT
npm install --prefix "$work" --ignore-scripts --no-audit --no-fund playwright-core@1.56.1
cp install/upgrade-browser.mjs "$work/"
openssl rand -hex 24 > "$work/password"
chmod 600 "$work/password"
git show "$old_sha:install/install.sh" > "$work/installer.sh"
sudo bash "$work/installer.sh" --local --dir "$root" --ref "$previous" --port 32993 --password-file "$work/password"
[[ $(sudo git -C "$root/source" rev-parse HEAD) == "$old_sha" ]]
before=$(sudo sha256sum "$root/.env")
sudo systemctl stop "$service.timer" "$service.service"

# Simulate only the not-yet-published GitHub tag, main ref and API responses.
# The installed updater still performs its own checks, build, backup and restart.
git clone --bare --no-local . "$work/candidate.git"
git -C "$work/candidate.git" update-ref refs/heads/main "$GITHUB_SHA"
git -C "$work/candidate.git" update-ref "refs/tags/$target" "$GITHUB_SHA"
sudo chown -R root:root "$work/candidate.git"
cp install/upgrade-fixture.py "$work/"
sudo mkdir "/etc/systemd/system/$service.service.d"
sudo tee "/etc/systemd/system/$service.service.d/fixture.conf" >/dev/null <<UNIT
[Service]
ExecStart=
ExecStart=/usr/bin/python3 $work/upgrade-fixture.py /usr/local/lib/$service/updater.py $root $target $GITHUB_SHA
UNIT
# Only the old container gets this preload. The updater uses the original Compose files.
cat > "$work/latest.cjs" <<JS
const original = global.fetch;
global.fetch = (url, options) => String(url) === 'https://api.github.com/repos/lensws/opendoist/releases/latest'
  ? Promise.resolve(Response.json({tag_name:'$target',draft:false,prerelease:false}))
  : original(url, options);
JS
chmod 644 "$work/latest.cjs"
cat > "$work/fixture.yaml" <<YAML
services:
  opendoist:
    environment:
      NODE_OPTIONS: --require=/tmp-release.cjs
    volumes:
      - $work/latest.cjs:/tmp-release.cjs:ro
YAML
dc -f "$work/fixture.yaml" up -d --no-build --wait --wait-timeout 120
sudo systemctl daemon-reload
sudo systemctl start "$service.timer"
sudo systemctl start "$service.service"
node "$work/upgrade-browser.mjs" "$previous" "$target" "$work/password"
[[ $(sudo git -C "$root/source" rev-parse HEAD) == "$GITHUB_SHA" ]]
[[ $(dc exec -T opendoist node -p "require('./package.json').version") == "${target#v}" ]]
[[ $(sudo sha256sum "$root/.env") == "$before" ]]
curl -fsS http://localhost:32993/healthz
sudo python3 - "$root" "$old_sha" "$GITHUB_SHA" <<'PY'
import json, pathlib, sqlite3, sys
root, old, new = sys.argv[1:]
snapshot, = (pathlib.Path(root) / 'backups').glob('release-*.sqlite')
assert snapshot.name.endswith('-' + new[:12] + '.sqlite')
assert pathlib.Path(str(snapshot)+'.previous-sha').read_text().strip() == old
db = sqlite3.connect(snapshot.as_uri()+'?mode=ro', uri=True)
assert db.execute('pragma integrity_check').fetchall() == [('ok',)]
row, = db.execute('select data from tasks').fetchall()
assert json.loads(row[0])['title'] == 'Upgrade canary'
print('Verified candidate SHA, configuration, SQLite integrity and task in backup.')
PY
