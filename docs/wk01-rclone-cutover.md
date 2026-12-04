# WK-01: переключение на офисные файлы / Office-only cutover

## Принятые уточнения

Решение пользователя от 23.11.2026: редактор — **OnlyOffice**, чтение и запись файлов — **rclone**, обновление индекса — опрос. Собственный Google API не добавляется в этот файловый путь. OAuth и существующий административный control plane не меняются. Это уточняет R-2.3 и WK-01, где указан Collabora и push + changes token.

rclone не даёт атомарного compare-and-swap для существующего файла. YourWiki проверяет свежие метаданные непосредственно перед записью, ID/размер/MD5 после неё и затем ещё раз читает метаданные. Обнаруженное расхождение после отправки — неопределённый конфликт, а не подтверждённое сохранение. Локальная очередь и восстановительные данные сохраняются штатным механизмом доставки. Проверка не устраняет гонку с внешним редактором между чтением версии и записью. На время редактирования в YourWiki нельзя одновременно править тот же файл непосредственно в Google, если требуется исключить эту гонку.

Интервал следующего опроса — 5 секунд после завершения успешного прохода, при ошибке — 10 секунд. Это не SLA обнаружения за 5 секунд: добавляются сканирование, очередь и обработка. Интерфейс читает SQLite-индекс, а не сканирует Drive при каждом раскрытии папки. Сканирование после перезапуска полное, без Google changes token. Сохраняется существующий режим [чтения оригиналов без постоянных локальных реплик](rclone-originals.md).

## Поведение переключателя

Обычный импорт во всех подключениях пропускает новые нативные Google Docs/Sheets/Slides. Одноразовая подготовка офисных копий запускается оператором командой `prepare`. До активации остаётся доступным чтение ранее привязанных Google-источников. Переключение хранится в SQLite **для конкретного подключения** и переживает перезапуск.

После переключения:

- Google Docs/Sheets/Slides не попадают в очередь импорта и не создают офисных копий.
- Старые непреобразованные Google-документы скрыты серверной проверкой доступа, включая прямые API-запросы и администратора. Офисные файлы, PDF и изображения остаются доступны по прежним ACL.
- Таблицы из описи исключений и их известные офисные копии скрыты в YourWiki. Объекты на Google Drive, их содержимое и облачные права не удаляются и не перемещаются.
- ID уже проиндексированного документа при преобразовании не меняется. Обновление существующей офисной копии использует обычную очередь доставки в тот же Drive ID.
- Повтор подготовки не создаёт ещё одну копию. Активация очищает оставшуюся очередь миграции выбранного подключения.

## Команды администратора

Сначала проверять **на отдельном тестовом подключении**, не на рабочей папке YNAW. Эти команды не являются автоматическим деплоем или разрешением переключить рабочую команду. Перед работой запустить текущую версию приложения для применения миграции схемы. Использовать среду того же релиза и того же workspace, что и provider-worker.

В примерах `WORKSPACE` — абсолютный каталог с `database.sqlite3` и `storage/`, `CONNECTION_ID` — ID тестового подключения. Пути внутри контейнера отличаются от хостовых. `rclone` должен быть смонтирован и доступен из процесса команды.

1. Получить свежий отчёт (база открывается read-only; команда не экспортирует содержимое и не записывает файлы на Drive):

   ```sh
   node apps/server/src/rclone/cutover-main.ts WORKSPACE plan CONNECTION_ID
   ```

2. Если есть опись таблиц со скриптами, сохранить **JSON-массив Google ID** этих таблиц в приватный файл, например `/private/script-sheets.json`. Опись — административные данные, не файл репозитория. ID должны относиться к таблицам данного подключения. Посмотреть план с исключениями:

   ```sh
   node apps/server/src/rclone/cutover-main.ts WORKSPACE plan CONNECTION_ID \
     --exclude /private/script-sheets.json
   ```

3. Подготовить переключение. Команда делает резервную копию SQLite рядом с базой, занимает общие leases источника/миграции, сохраняет опись и выполняет безопасные операции. При занятом воркере команду повторить после завершения его прохода. Открытые офисные сессии и незавершённые операции документа блокируют его подготовку; закрыть редакторы перед обслуживанием.

   ```sh
   YOURWIKI_NATIVE_MIGRATE=yes YOURWIKI_DRIVE_TRANSPORT=rclone \
   node apps/server/src/rclone/cutover-main.ts WORKSPACE prepare CONNECTION_ID \
     --acknowledge-rclone-race --exclude /private/script-sheets.json
   ```

   Флаг `--exclude` необязателен: без него используется сохранённая опись. Новая опись заменяет предыдущую до переключения. Неизвестные ID, неоднозначные Drive-пути и неподдерживаемые исключения отклоняются. Флаг acknowledgment подтверждает ограничение внешней конкурентной записи; он не отключает проверки версий.

4. Дать обычному provider-worker подтвердить обновления существующих копий и синхронизировать внешние офисные правки. Повторять `plan` и при необходимости `prepare`. Команда подготовки не включает office-only автоматически.

5. Когда `canActivate: true`, закрыть редакторы, убедиться в готовности команды к переключению и отдельно активировать:

   ```sh
   YOURWIKI_NATIVE_MIGRATE=yes YOURWIKI_DRIVE_TRANSPORT=rclone \
   node apps/server/src/rclone/cutover-main.ts WORKSPACE activate CONNECTION_ID \
     --acknowledge-rclone-race
   ```

   Активация заново читает каталог, требует готового отчёта и свободных офисных сессий. Если воркер занят, команда завершится конфликтом без переключения. Отмена переключения простым удалением строки из базы не поддерживается: это обход проверок и аудита.

`prepare` и `activate` записываются в `administration_audit`. Бэкап перед подготовкой содержит базу, **не полный снимок файлов Drive**. Сохранять также штатные резервные копии workspace и ключей. Команды не меняют облачные ACL и не выполняют административное снятие доступов/перенос оригиналов в бэкап.

## Статусы отчёта

| Статус | Действие |
|---|---|
| `create` | Нет индексированной копии: подготовка импортирует свежий экспорт и создаёт один офисный файл |
| `migrate` | Google-документ уже проиндексирован: преобразовать, сохранив Wiki ID |
| `sync_required` | Дождаться обычной синхронизации; подготовка приближает проверку источника |
| `refresh` | Изменился только Google-оригинал: поставить свежий экспорт в очередь записи существующей копии |
| `pending` | Дождаться подтверждения доставки |
| `both_changed` | После последней синхронизации менялись обе стороны; согласовать вручную |
| `missing_target` | Восстановить/найти существующую копию; новая автоматически не создаётся |
| `local_conflict` | Закрыть редакторы/решить незавершённые операции или локальные расхождения |
| `excluded` | Таблица из описи; при активации её известная копия скрывается |
| `target_changed` | Изменена только офисная сторона, синхронизация подтверждена; правки сохраняются |
| `ready` | Дополнительных операций не требуется |

Во время финального переключения остановить внешние правки Google-оригиналов: свежий отчёт не является блокировкой Google. После подтверждённой активации вновь добавленные Google-файлы игнорируются.

## Проверки и границы приёмки

Автоматические тесты покрывают политику импорта до/после, ACL и сброс кэша решений, scoped/idempotent activation, свежий экспорт без копии, сохранение адреса, обновление существующей копии через очередь, обе стороны конфликта, опись скриптов, preflight/postflight записи.

```sh
node tools/release/test-rclone-cutover.mjs
node tools/release/test-rclone-cutover-prepare.mjs
node tools/release/test-rclone-save-verification.mjs
node tools/release/test-rclone-cutover-api.mjs
```

Критерии реального Drive (20 открытий без роста числа объектов, внешний редактор, появление за 30 секунд, перезапуск mount), браузер OnlyOffice и сетевые замеры проверяются отдельно на тестовой папке. Эти unit/integration тесты их не заменяют. Настоящее атомарное исключение внешней перезаписи и продолжение с Google changes token **не реализованы** в согласованном rclone-only варианте. Жёсткий общий лимит всех рендеров/временных файлов через настройки сайта также не добавлен этой доработкой; действующие лимиты и исключения VFS описаны в `rclone-originals.md`.

## Локальный замер 23.11.2026

Синтетический SQLite-индекс: 1000 офисных файлов, Node 26.13.1, 15 измерений после прогрева. Медиана холодной проверки read/write всех 1000 файлов: 139,65 мс до и 140,87 мс после; p95 — 150,26 и 183,67 мс. Выдача локального списка с ACL и JSON после изменения: медиана 268,31 мс, p95 375,00 мс. Это не замер сетевого API, загрузки из Drive, браузерного рендера или запуска OnlyOffice и не подтверждает их SLA. Базовый AccessService взят из HEAD перед этой доработкой.

Воспроизведение из корня репозитория (сохранить baseline до коммита изменения):

```sh
git show HEAD:apps/server/src/access.ts > /tmp/yourwiki-access-before.ts
node tools/release/benchmark-rclone-cutover.mjs /tmp/yourwiki-access-before.ts
```

## English

OnlyOffice remains the editor. rclone is the file transport; SQLite serves navigation/search, and polling replaces Google push/change tokens. Automatic discovery skips new native Google documents for every connection. The explicit preparation command performs the one-time Office migration. Previously bound native sources remain readable until per-connection cutover.

Use `plan` for a fresh read-only inventory, `prepare` to create missing Office copies or queue fresh exports into existing copies, and `activate` only after `canActivate` becomes true. Script-sheet exclusions are a private JSON array of Google IDs. Existing Wiki IDs and Drive target IDs are retained; Google originals and Drive permissions are never deleted or modified by this tool. Preparation and activation are audited, backed up and lease-protected. Concurrent edits on both sides require manual resolution.

Preflight plus two post-upload metadata observations detect many conflicts, but rclone does not offer atomic conditional replacement. Avoid simultaneous editing of the same file directly in Google and in YourWiki. Five seconds is the delay *after* each completed poll, not a visibility guarantee. Real Drive/OnlyOffice tests and end-to-end performance measurements remain necessary before production cutover.
