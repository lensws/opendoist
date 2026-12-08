#!/usr/bin/env bash
# Run from the trusted installation source, once per standalone installation.
set -euo pipefail
umask 077
install_dir=${1:-/opt/opendoist}
[[ $# -le 1 && $install_dir =~ ^/[a-zA-Z0-9/_-]+$ && $install_dir != / && $install_dir != */ ]] || exit 64
[[ $EUID == 0 && ! -L $install_dir && -f $install_dir/.opendoist-installer && $(stat -c %u "$install_dir") == 0 ]] || { echo 'Нужна установка мастером, принадлежащая root.' >&2; exit 1; }
for item in updates updater.compose.yaml .install.lock source; do [[ ! -L $install_dir/$item ]] || exit 1; done
command -v python3 >/dev/null || { echo 'Установите python3.' >&2; exit 1; }
command -v systemctl >/dev/null && [[ -d /run/systemd/system ]] || { echo 'Для кнопки обновления нужен systemd.' >&2; exit 1; }
# Installer already holds this lock when invoking the setup helper.
if [[ ${OPENDOIST_INSTALLER_LOCKED:-} != 1 ]]; then exec 9>"$install_dir/.install.lock"; flock -n 9 || exit 1; fi
identity=$(printf '%s' "$install_dir" | sha256sum | cut -c1-12)
service="opendoist-updater-$identity"
helper_dir="/usr/local/lib/$service"
install -d -m 755 "$helper_dir"
install -m 755 "$(dirname "${BASH_SOURCE[0]}")/updater.py" "$helper_dir/updater.py"
install -d -m 1770 -o root -g 1000 "$install_dir/updates"
if [[ ! -e $install_dir/updates/status.json ]]; then
  printf '%s\n' '{"protocol":1,"state":"idle"}' > "$install_dir/updates/status.json"
  chmod 644 "$install_dir/updates/status.json"
fi
cat > "$install_dir/updater.compose.yaml" <<'COMPOSE'
services:
  opendoist:
    environment:
      OPENDOIST_UPDATE_DIR: /run/opendoist-updates
    volumes:
      - ./updates:/run/opendoist-updates
COMPOSE
cat > "/etc/systemd/system/$service.service" <<UNIT
[Unit]
Description=OpenDoist release updater ($identity)
After=docker.service network-online.target
Requires=docker.service
[Service]
Type=oneshot
ExecStart=/usr/bin/python3 $helper_dir/updater.py $install_dir
TimeoutStartSec=40min
UMask=0077
UNIT
cat > "/etc/systemd/system/$service.timer" <<UNIT
[Unit]
Description=Process OpenDoist update requests ($identity)
[Timer]
OnBootSec=15s
OnUnitInactiveSec=10s
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now "$service.timer"
if [[ ${OPENDOIST_INSTALLER_LOCKED:-} != 1 ]]; then
  ( unset OPENDOIST_PASSWORD PUBLIC_URL COOKIE_SECURE PORT COMPOSE_PROJECT_NAME
    docker compose --project-directory "$install_dir" --env-file "$install_dir/.env" -f "$install_dir/compose.yaml" -f "$install_dir/updater.compose.yaml" up -d --no-build --wait --wait-timeout 180 opendoist )
fi
printf 'Обновление из приложения подключено: %s\n' "$service"
