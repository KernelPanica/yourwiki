# YourWorkspace одним Compose-файлом

## Как обновлять установку

Сохраните рабочий файл `.env`. В новой установке `YOURTASK_KEY_PREFIX` по умолчанию равен `TASK`. Если на действующей установке префикс не задан, Task продолжит серию по последней рабочей карточке. Явное значение действует только для новых карточек. Существующие ключи и ссылки не переписываются.

Общий цвет значков между сервисами включается параметром `YWS_ACCENT_SHARING` из примера окружения. Укажите только доверенные адреса одной установки. С пустой настройкой каждый сайт хранит цвет отдельно.

Шаблоны в релизе взяты из проверенного снимка `vendor/workspace-kit` этого продукта. Для обновления шаблонов в исходниках измените `YourWorkspace/deploy`, затем выполните в `YourWorkspace/sdk` команды `node scripts/mechanism-lock.mjs --write` и `npm run sdk:check:products`. В снимок попадают только этот документ, Compose и пример окружения.

Комплект запускает YourSpace, YourTask, YourWiki и YourDash из готовых образов. Один PostgreSQL хранит четыре отдельные базы с отдельными владельцами. Один Redis обслуживает сессии и кэши через разные логические базы. Исходники и сборка приложений на сервере не требуются.

Скачайте `full-workspace.compose.yaml` и `full-workspace.env.example` из одного выпуска в отдельный каталог. Команды ниже предназначены для новой установки с пустыми томами. Существующую рабочую установку переносите с согласованным бэкапом и проверкой восстановления.

## Перед запуском

Нужны Docker Engine, Docker Compose v2.23.1+ и настроенный HTTPS-прокси. Четыре публичных адреса должны открываться из браузера и из контейнеров, включая адрес YourSpace. Прокси передаёт `Host`, `X-Forwarded-Proto` и `X-Forwarded-For`. Порты продуктов публикуются на loopback хоста.

| Продукт | Адрес в примере | Порт на хосте |
| --- | --- | --- |
| YourSpace | `https://space.example.org` | `127.0.0.1:3200` |
| YourTask | `https://task.example.org` | `127.0.0.1:3000` |
| YourWiki | `https://wiki.example.org` | `127.0.0.1:3100` |
| YourDash | `https://dash.example.org` | `127.0.0.1:3400` |

Замените домены своими. PostgreSQL и Redis не публикуют порты на хосте. Если прокси работает в контейнере, подключите его к сети Compose либо используйте другой явно настроенный маршрут к loopback-портам.

Для планирования памяти учтите фоновые процессы Wiki. Заданные лимиты всех сервисов суммарно превышают 5 ГБ. Конвертация офисных файлов получает до 1,5 ГБ. Сама конфигурация не измеряет требуемую производительность для конкретной команды.

## Образы и секреты

```sh
umask 077
cp full-workspace.env.example .env
chmod 600 .env
```

В `.env` задайте публичные адреса и семь разных случайных 64-символьных hex-значений для `YWS_PG_ADMIN_PASSWORD`, четырёх `YWS_*_DB_PASSWORD`, `YWS_REDIS_PASSWORD` и `YWS_TASK_SECRET_KEY`. Каждое значение можно получить командой `openssl rand -hex 32`. Hex-формат позволяет безопасно подставлять пароль в URI без дополнительного кодирования.

Переменные `YWS_*_CLIENT_SECRET` и `YWS_ADMIN_SUB` пока оставьте пустыми. Они заполняются после регистрации администратора и OIDC-клиентов в YourSpace.

По умолчанию используются следующие образы.

| Переменная | Образ |
| --- | --- |
| `YWS_YOURSPACE_IMAGE` | `ghcr.io/kernelpanica/yourspace:full-workspace` |
| `YWS_YOURTASK_IMAGE` | `ghcr.io/kernelpanica/yourtask:full-workspace` |
| `YWS_YOURWIKI_IMAGE` | `ghcr.io/kernelpanica/yourwiki:full-workspace` |
| `YWS_YOURDASH_IMAGE` | `ghcr.io/kernelpanica/yourdash:full-workspace` |

Для воспроизводимой установки укажите ссылки `ghcr.io/...@sha256:...` из релизов. Вариант `full-workspace` содержит PostgreSQL и Redis-бэкенды. Образы других вариантов могут требовать другую конфигурацию хранилищ.

Определите команду для текущего терминала.

```sh
workspace_compose() {
  docker compose --env-file .env -f full-workspace.compose.yaml "$@"
}
workspace_compose config --quiet
workspace_compose pull
```

## Создание томов и YourSpace

```sh
workspace_compose run --rm --no-deps initialize
workspace_compose up -d --wait postgres redis
workspace_compose up -d --wait yourspace
workspace_compose exec yourspace node src/cli.ts init your.name "Your Name"
```

Введите пароль администратора по запросу. Сохраните UUID, который CLI выведет в сообщении `Суперадмин создан (...)`, в `YWS_ADMIN_SUB`. Он станет исходным OIDC subject администратора для остальных продуктов. Укажите выбранные логин и имя в `YWS_ADMIN_LOGIN` и `YWS_ADMIN_NAME`.

Откройте YourSpace по публичному HTTPS-адресу и завершите настройку второго фактора.

Сервис `initialize` сохраняет новые ключи в отдельном томе `private-keys`. Повторный запуск сохраняет существующие ключи шифрования и сессий. Он также выставляет права на пустые тома и создаёт `runtime/wiki-seccomp.json` из профиля, встроенного в Compose-файл. Это тот же профиль системных вызовов, который поставляется с YourWiki. Исходники Wiki для этого не нужны.

## Регистрация клиентов единого входа

Замените адреса в следующих командах своими публичными HTTPS-адресами.

```sh
workspace_compose exec yourspace node src/cli.ts client add yourtask YourTask \
  https://task.example.org/api/v1/auth/callback --logout https://task.example.org/
workspace_compose exec yourspace node src/cli.ts client add yourwiki YourWiki \
  https://wiki.example.org/api/auth/yourspace/callback --logout https://wiki.example.org/ --scope google_identity
workspace_compose exec yourspace node src/cli.ts client add yourdash YourDash \
  https://dash.example.org/auth/callback --logout https://dash.example.org/
```

Только YourWiki запрашивает `google_identity`, чтобы сверить привязанный аккаунт Google. Перед выдачей разрешения проверьте адрес возврата Wiki. Без этого разрешения YourSpace отклонит запрос входа Wiki с ошибкой `invalid_scope`. При обновлении существующего клиента `yourwiki` разрешение добавляется автоматически.

CLI показывает каждый секрет один раз. Перенесите их в соответствующие `YWS_TASK_CLIENT_SECRET`, `YWS_WIKI_CLIENT_SECRET` и `YWS_DASH_CLIENT_SECRET` в `.env`.

Повторно запустите инициализатор. Он запишет секрет Wiki в файл с владельцем UID 10001 и закрытыми правами. Путь к файлу используется реальным OIDC-механизмом Wiki.

```sh
workspace_compose run --rm --no-deps initialize
workspace_compose --profile bootstrap run --rm --no-deps wiki-init
workspace_compose up -d --wait
workspace_compose ps
```

`wiki-init` создаёт новую файловую привязку Wiki и исходного администратора в её БД. Запускайте его один раз при первой установке. Он отказывает, если рабочее пространство уже существует. Обычный `up` не включает этот профиль.

Войдите во все продукты и проверьте доступ администратора, создание тестовой задачи, сохранение небольшого документа и вход в Dash. Администратор YourSpace и локальные права продукта выполняют разные операции. Назначение остальных пользователей делайте через доступный в продукте интерфейс управления правами.

## Что сохраняется

| Том | Содержимое |
| --- | --- |
| `postgres-data` | Базы `yourspace`, `yourtask`, `yourwiki`, `yourdash` |
| `redis-data` | Постоянный AOF Redis |
| `space-data` | Локальные данные YourSpace |
| `space-backups` | Зашифрованные резервные копии YourSpace |
| `task-data` | Вложения и локальные данные YourTask |
| `wiki-data` | Рабочая привязка Wiki, ключ шифрования, локальные файлы и рабочие данные |
| `wiki-backups` | Место для явно подготовленных копий Wiki |
| `dash-data` | Локальные данные Dash |
| `private-keys` | Ключи Space, ключ сессий Dash и закрытые конфигурационные файлы Wiki |

Имя проекта добавляется к именам томов. После установки сохраняйте `YWS_PROJECT_NAME` и каталог с `.env`. Изменение имени проекта создаёт другой набор томов. `runtime/wiki-seccomp.json` можно восстановить повторным запуском `initialize`.

Ключи Space и Dash создаются отдельно от БД и резервных копий. Сохраните защищённую внешнюю копию тома `private-keys` и `.env`. Для восстановления Wiki нужны согласованные PostgreSQL-данные и `wiki-data` с исходным ключом и идентификатором рабочей привязки.

## Базы и Redis

У продуктов роли `yourspace`, `yourtask`, `yourwiki` и `yourdash`. Каждая роль владеет своей базой, а доступ PUBLIC к этим четырём базам и схемам отозван. Учётные данные PostgreSQL-администратора доступны только контейнеру PostgreSQL.

| Redis DB | Назначение |
| --- | --- |
| 0 | Сессии YourSpace |
| 1 | Сессии YourTask |
| 2 | Сессии YourWiki |
| 3 | Сессии YourDash |
| 4 | Кэш YourTask |
| 5 | Кэш YourWiki |

Сессии также используют отдельные пространства имён. Логические базы Redis разделяют ключи, аутентификация Redis в этом комплекте общая. При требовании разграничения доступа между приложениями нужны отдельные Redis-инстансы или отдельно проверенные ACL. Изменение пароля в `.env` не меняет пароль уже существующей роли PostgreSQL. Ротацию выполняйте согласованно в БД и настройках приложений.

## Дополнительные интеграции

Свежая Wiki работает с локальными файлами. Образ также содержит поддержку Google Drive через rclone. Подключение Drive требует отдельной настройки учётной записи, mount-процесса и его прав. Комплект не копирует содержимое Drive и не выполняет миграцию Google-файлов.

Dash запускается с пустым набором дополнительных адаптеров. Подключайте источники и права явно. API-ключи каждого продукта управляются на `/API`.

## Обновление

Сначала проверьте релиз, миграции и процедуру резервного копирования продукта. Перед изменением рабочей установки подготовьте и проверьте согласованные копии БД, файлов и ключей. Отдельно сохраните `.env` с прежними digest образов. Локальные тома с бэкапами не заменяют внешнюю резервную копию.

Обновите `YWS_YOURSPACE_IMAGE`, `YWS_YOURTASK_IMAGE`, `YWS_YOURWIKI_IMAGE` и `YWS_YOURDASH_IMAGE` на выбранные digest, затем выполните команды в согласованное окно обслуживания.

```sh
workspace_compose pull
workspace_compose up -d --wait
workspace_compose ps
```

Совместимость схемы с предыдущей версией определяется продуктом. Возврат старого образа сам по себе не отменяет миграции БД. Удаление томов через `down -v` уничтожает данные установки.
