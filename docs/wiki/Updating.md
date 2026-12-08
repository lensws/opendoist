# Обновление OpenDoist

Стабильные версии публикуются в [GitHub Releases](https://github.com/lensws/opendoist/releases) с номерами `vX.Y.Z`. Коммит в `beta` ещё не является стабильным выпуском.

## Из приложения

Откройте **Настройки → Обновления**. Здесь видны установленная версия, последний стабильный выпуск и ссылка «Что изменилось».

1. Нажмите **Проверить обновления** или включите проверку раз в сутки.
2. Если есть новая версия, возле настроек появится отметка.
3. Нажмите **Обновить** и подтвердите установку. Состояние операции показывается в том же разделе.
4. После успешного запуска нажмите **Перезагрузить страницу**.

Проверка раз в сутки по умолчанию выключена. Она обращается к публичному API GitHub, не передаёт задачи и **не устанавливает обновления автоматически**. Без доступа к GitHub приложение продолжает работать; проверку можно повторить позже.

Кнопка установки работает для Linux-установок через мастер, где подключён серверный сервис обновления. Он требует Python 3, systemd и Docker Compose. Мастер подключает его автоматически; `--no-updater` отключает этот шаг. Для ручного Docker, Node.js и порталов под управлением Actions остаются способы ниже.

## Что делает кнопка «Обновить»

Сервер принимает только номер последнего стабильного выпуска из `lensws/opendoist`, проверяет принадлежность коммита `main` и успешный CI. При локальных изменениях исходников установка отменяется.

Сначала собирается образ при работающем старом контейнере. Затем сохраняется полная SQLite-копия, включая вложения, и запускается новый контейнер. Проверяются healthcheck и версия. При ошибке сервис пытается вернуть прежний код и образ. База автоматически не откатывается: это могло бы удалить свежие данные. Несовместимая миграция может потребовать [ручного восстановления](https://github.com/lensws/opendoist/wiki/Backups).

Копии лежат в `backups/release-*.sqlite` каталога установки, прежний SHA — рядом. После успешного обновления удаляются созданные этим сервисом копии старше 30 дней, кроме последней. Остальные резервные копии не затрагиваются. Во время замены контейнера возможна короткая пауза.

Приложение не получает Docker socket. Отдельный root-сервис читает запрос с номером версии; его программа и конфигурация принадлежат root. Обновление приложения не заменяет этот сервис, `.env`, Compose или Caddy. Изменения серверного сервиса устанавливаются администратором отдельно.

## Подключить кнопку к существующей установке мастером

Сначала обновите приложение до версии с поддержкой обновлений (0.2.0 или новее). Команды ниже выполняются от root и **только для установки мастером**, не для наших prod/beta/enki. Замените `vX.Y.Z` на опубликованную версию, `/opt/opendoist` — на ваш каталог. Остановите прежний таймер автообновления, если настраивали его по старой инструкции: `systemctl disable --now opendoist-update.timer`.

```bash
(
  set -e
  cd /opt/opendoist
  test -f .opendoist-installer
  test -z "$(git -C source status --porcelain)"
  exec 9>.install.lock
  flock -w 600 9
  compose() {
    local extra=()
    test ! -f updater.compose.yaml || extra=(-f updater.compose.yaml)
    docker compose -f compose.yaml "${extra[@]}" "$@"
  }
  mkdir -p backups
  chmod 700 backups
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  git -C source rev-parse HEAD > "backups/$stamp.previous-sha"
  compose exec -T opendoist node server/backup.js "/app/data/update-$stamp.sqlite"
  compose cp "opendoist:/app/data/update-$stamp.sqlite" "backups/$stamp.sqlite"
  chmod 600 "backups/$stamp.sqlite"
  compose exec -T opendoist rm -- "/app/data/update-$stamp.sqlite"
  git -C source fetch origin tag vX.Y.Z
  git -C source checkout --detach vX.Y.Z
  OPENDOIST_INSTALLER_LOCKED=1 bash source/install/enable-updates.sh /opt/opendoist
  compose up -d --build --wait --wait-timeout 180
)
```

Нужен установленный Python 3 (Ubuntu/Debian: `apt-get install python3`). Проверьте `/healthz` и вход. Через 15–30 секунд в настройках появится подключённый сервис. В дальнейшем достаточно кнопки в приложении.

Повторный запуск мастера сохраняет прежний SHA и **не обновляет приложение**. Для обновления самого серверного сервиса из доверенной установленной версии повторно выполните `sudo bash /opt/opendoist/source/install/enable-updates.sh /opt/opendoist`.

## Диагностика сервиса

Имя сервиса выводится при подключении: `opendoist-updater-<идентификатор>`. Его таймер проверяет очередь запросов раз в 10 секунд, но ничего не устанавливает без команды пользователя.

```bash
systemctl list-timers 'opendoist-updater-*'
sudo journalctl -u opendoist-updater-<идентификатор>.service -n 100 --no-pager
sudo systemctl disable --now opendoist-updater-<идентификатор>.timer
```

Отключение таймера не останавливает уже начатую установку. После аварийного прерывания проверьте состояние контейнера, исходников и backup вручную. Не запускайте два механизма обновления для одного экземпляра.

## Ручной Docker: установка через git clone

В каталоге с `compose.yaml` и `.env` выполните блок целиком. Если вы не root, используйте оболочку `sudo -i`. Перед запуском убедитесь, что `git status --short` пуст, и сохраните локальные изменения отдельно.

```bash
(
  set -e
  mkdir -p backups
  chmod 700 backups
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  git rev-parse HEAD > "backups/$stamp.previous-sha"
  docker compose exec -T opendoist node server/backup.js "/app/data/update-$stamp.sqlite"
  docker compose cp "opendoist:/app/data/update-$stamp.sqlite" "backups/$stamp.sqlite"
  chmod 600 "backups/$stamp.sqlite"
  docker compose exec -T opendoist rm -- "/app/data/update-$stamp.sqlite"
  git fetch origin tag vX.Y.Z
  git checkout --detach vX.Y.Z
  docker compose up -d --build --wait --wait-timeout 180
  git rev-parse HEAD
)
```

Затем проверьте `https://ваш-домен/healthz` и вход в приложение. Замените `vX.Y.Z` на номер из [Releases](https://github.com/lensws/opendoist/releases). Для тестовой версии используйте ветку `beta`.

## Node.js без Docker

Остановите процесс приложения через используемый менеджер процессов. В каталоге проекта сохраните прежний SHA и базу, затем обновитесь:

```bash
(
  set -e
  mkdir -p backups
  chmod 700 backups
  stamp=$(date -u +%Y%m%dT%H%M%SZ)
  git rev-parse HEAD > "backups/$stamp.previous-sha"
  node --env-file-if-exists=.env server/backup.js "backups/$stamp.sqlite"
  chmod 600 "backups/$stamp.sqlite"
  git fetch origin tag vX.Y.Z
  git checkout --detach vX.Y.Z
  npm ci
  npm test
)
```

Нужен Node.js 24+. Перезапустите приложение штатным менеджером процессов (для запуска в терминале — `npm start`) и проверьте `/healthz`. Если задан нестандартный `DATABASE_PATH`, передайте его и скрипту backup.

## Откат вручную

Прежний SHA записан рядом с backup. Для установки мастером выполните `git -C /opt/opendoist/source checkout --detach <прежний-SHA>`, затем из `/opt/opendoist` — `docker compose -f compose.yaml -f updater.compose.yaml up -d --build --wait --wait-timeout 180`. Если сервис обновлений не подключён, уберите второй `-f`. Для обычного клона выполните checkout в его каталоге, для Node.js — также `npm ci` и перезапуск процесса.

Откат кода не откатывает базу. Перед восстановлением снимка сохраните текущую базу: записи после снимка будут потеряны. Не используйте `docker compose down -v` для обновления — эта команда удаляет данные.

## Наши порталы и выпуск новых версий

`beta.lensws.be` обновляется из `beta` после тестов. После проверки владелец разрешает релиз, проверенный SHA переносится в `main`, CI снова выполняет тесты и последовательно обновляет `do.lensws.be` и `enki.lensws.be`. После успешного деплоя публикуется GitHub Release для новой версии из `package.json`. Эти порталы не используют установку по кнопке. [Настройка GitHub Actions](https://github.com/lensws/opendoist/wiki/Deployment).

Уведомления о выпусках можно получать и через GitHub: Watch → Custom → Releases на странице репозитория.
