# Общие механизмы интерфейса

Общие компоненты поставляются в пакетах SDK. Продукт устанавливает их из `vendor/sdk`. Управление фокусом и состоянием запроса доступно через `@yourworkspace/client/interactions`, проверка сеанса через `@yourworkspace/client/session-heartbeat`. Сборка YourSpace подключает файлы из установленных пакетов.

## Оформление установки

Материализатор токенов выбирает одну палитру blue, olive, orange, purple или green и режим light, dark или adaptive. Затем `compileInstallationCss` обрабатывает CSS продукта. Adaptive оставляет исходные правила. Фиксированный режим убирает правила для других явных значений `data-theme` и `data-yws-theme`, раскрывает подходящие условия `prefers-color-scheme` и сохраняет остальные условия медиа-запроса. Для темы используйте явные атрибуты, одиночный `:not([data-theme=…])` и простые медиа-запросы с условиями, объединёнными `and` или запятыми. Терминальная тема YourWiki доступна в adaptive. Палитра страницы API-ключей генерируется из выходного CSS токенов перед упаковкой серверного кода.

## Диалоги, подтверждение и сообщения

`mountDialog` задаёт начальный фокус, ограничивает Tab и Shift+Tab верхним окном и передаёт Escape обработчику закрытия. Очистка закрывает нативный диалог, восстанавливает прокрутку и возвращает фокус доступному инициатору. `submissionGuard` блокирует повторную отправку до завершения Promise. Во время операции кнопки подтверждения и отмены недоступны. После ошибки диалог остаётся открытым, а подтверждение снова возможно. Права, формулировки, необходимость отдельной проверки состояния и способ повторной попытки определяет операция продукта.

`noticeRole` возвращает `alert` для ошибки и `status` для прогресса и результата. Действия и подписи локализуются в продукте. Примеры интеграции используют диалог и подтверждение в SDK, диалог и Toast в YourTask, журнал в YourDash, предпросмотр истории и безвозвратное удаление в YourWiki, подтверждение импорта и HTML-сообщения в YourSpace.

## Поиск участников

`directorySearch` выполняет регистронезависимый поиск подстроки в одном поле. Поддерживаются полное и отображаемое имя, ник и логин. Логин можно ввести с начальным `@`. Пробелы по краям запроса убираются, Unicode нормализуется в NFC. Пустой запрос оставляет все доступные результаты. Сопоставление пропускает поля с отметкой маскировки. Сервер или клиент передаёт уже разрешённые записи и поля. Город, гильдия и статус остаются отдельными фильтрами там, где их предлагает продукт.

| Продукт | Где применяется |
| --- | --- |
| YourSpace | Серверная страница `/people?q=…`. Сохраняет фильтр статуса и применяет поиск к публичной проекции каталога. |
| YourTask | Страница `/people` и API `/api/v1/people?q=…`. Сохраняет разграничение видимости и фильтр деактивации. |
| YourDash | Живой справочник `/directory` и автономная демонстрация. Автономные данные предоставляют имя и ник. В живом справочнике доступны все четыре поля. |
| YourWiki | Поиск документов использует собственные поля. Страницы со справочником участников нет. |

## Проверки

- `node --test shared-sdk/tests/starter/shared-ui.test.mjs` проверяет компилятор, фильтр и защиту от повторной отправки.
- `node shared-sdk/tests/tokens/installations-browser.mjs` проверяет 15 установочных профилей, включая CSS с ограничением ширины и палитру серверной страницы.
- В YourSpace команда `node scripts/people-import.browser.mjs` проверяет подтверждение импорта на узком и широком экране с клавиатурой, отказом, повтором и сохранением результата. `node --test test/directory.test.ts` проверяет серверный поиск.
- В YourTask команда `npm test --workspace @yourtask/api -- tests/directory.test.ts` проверяет API. Команда `npm test --workspace @yourtask/web -- src/test/directory.test.tsx src/test/estimates-confirm.test.tsx` проверяет справочник и подтверждение.
- В YourDash соберите приложение и запустите `node --import tsx tests/live-directory-expanded.mjs`. Сценарий проверяет компактный и широкий справочники, поиск, маскировку, независимые фильтры и повтор загрузки.
- В YourWiki команда `node tools/release/test-purge-confirmation-browser.mjs` проверяет окно безвозвратного удаления на узком экране с имитацией ответа операции.

## Недоступность входа и активный редактор

`startSessionHeartbeat` проверяет `GET /api/session/heartbeat` сразу при открытии защищённой страницы, через 5 секунд при здоровом соединении и каждую секунду в период недоступности. Срок берётся из ответа сервера. Если ответ не дошёл, отсчёт начинается с первого сетевого сбоя и длится максимум 30 секунд. Ответ 401 завершает сессию сразу. Успешная проверка в пределах срока убирает плашку и возвращает обычную частоту запросов.

`render-session-banner.mjs` генерирует разметку и стили из `@yourworkspace/ui Banner` с `tone="error"`. Счётчик доступен как отдельный элемент `role="timer"` с `aria-live="off"`. Число меняется без повторного объявления ошибки. Команда `node scripts/render-session-banner.mjs --check` сверяет сгенерированные исходники после сборки UI.

В течение отсчёта пользователь может сохранить правки обычным способом. После окончания локальные черновики встроенных редакторов остаются открытыми для копирования, а запросы записи блокируются. Внешний офисный iframe остаётся открытым, чтобы можно было скопировать локальный текст. YourWiki останавливает собственные запросы сохранения и проверки офисной сессии. Интерфейс внутри стороннего iframe управляется внешним редактором.

Документ можно открыть заново после повторного входа. На экране с черновиком ссылка входа открывается в новой вкладке. Маркер `yws_expired_session` содержит только отпечаток завершённого браузерного сеанса. Сервер сопоставляет его с текущей cookie-сессией до выдачи защищённого экрана. Новый вход выдаёт другой отпечаток, который старый маркер не блокирует.

- В SDK команда `node tests/browser/session-heartbeat.browser.mjs` проверяет error preset в светлой и тёмной темах, семантику таймера, восстановление связи и завершение сессии.
- В YourSpace команда `node scripts/session-heartbeat.browser.mjs` проверяет отключение сети, readonly-черновик, обычную перезагрузку и вход с новым сеансом.
- В YourDash команда `node --import tsx tests/session-heartbeat.browser.mjs` после сборки проверяет установленные страницы integrated и standalone.
- В YourTask команда `npm test --workspace @yourtask/web -- src/test/session-heartbeat.test.tsx` проверяет запрос до истечения, задержку повторного входа в открытом редакторе и блокировку записи после срока.
- В YourWiki команда `node --import ../YourTask/node_modules/tsx/dist/loader.mjs tools/release/test-session-heartbeat-browser.mjs` после web-сборки проверяет сохранение и копирование Markdown. Команда `node tools/release/test-office-session-retention-browser.mjs` проверяет сохранение кадра и копирование с отдельного origin.

## Проверка версий

Обновите версию изменённого пакета. Соберите SDK и протестируйте его с отдельным приложением. Установщик сначала проверит старые контрольные суммы всех четырёх продуктов. Изменённый вручную архив остановит обновление до записи файлов. Подготовленные команды выполняются в каталоге YourWorkspace/sdk.

```sh
node scripts/mechanism-lock.mjs --write --sdk-only
pnpm run build
pnpm run pack:release dist/checked-release
pnpm run test:consumer dist/checked-release
node scripts/product-packages.mjs --install dist/checked-release
node scripts/sync-sdk-reference.mjs dist/checked-release
node scripts/mechanism-lock.mjs --write
node scripts/mechanism-lock.mjs
node scripts/product-contract-workflows.mjs --check
```

Lock refresh verifies the package pins and their SHA-512 entries in each lockfile.
An application can keep its existing UI release while upgrading the portable client,
service, PostgreSQL and shell packages.

Each product has `npm run sdk:check`. This verifies the installed snapshot offline.
If `../YourWorkspace/sdk` exists, it also verifies the current SDK files and compares
their source fingerprint to the installed one. `YWS_SDK_ROOT=/path/to/sdk` selects an
explicit checkout (a missing explicit checkout fails). No sibling clone or network
is required. Product contract CI performs this check before installation/tests.
Root builds check the same pins; YourSpace's root `build` checks before building bio
assets. Direct partial asset builds remain independent. Task's Docker build contains
only part of the source tree, so its prebuild explicitly permits missing snapshot
files while checking every present file and current provenance; full snapshot
verification remains mandatory in CI and `sdk:check`. Never use the partial mode to
approve a release snapshot. SDK builds check the canonical lock without consumers.

These hashes detect accidental drift, not publisher authenticity. Review generated
changes and source changes together before refreshing locks. PostgreSQL transport
changes in other branches must be resynchronized before refreshing all locks again.

See [Asynchronous PostgreSQL transport](async-postgres-transport.md) for the staged async transition.
