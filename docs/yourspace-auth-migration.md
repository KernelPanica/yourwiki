# YourWiki → YourSpace identity

## Own sessions / Собственные сессии

В «Мой аккаунт» показаны действующие локальные сессии YourWiki, текущая сессия и срок действия каждой. Вход на нескольких устройствах разрешён. Можно завершить отдельную сессию или все сессии YourWiki, включая текущую. Общая сессия YourSpace и сессии других продуктов управляются в соответствующих продуктах. Для новых сеансов видны устройство и время входа. Для старых записей эти сведения могут отсутствовать.

The normal My account page lists the user's valid YourWiki sessions, marks the current session and shows expiration times. Multiple devices may remain signed in. Users can end one session or all local sessions, including the current one. YourSpace and other products manage their sessions separately. New sessions include a device label and sign-in time. Older records may lack them.

API: `GET /api/account/sessions` returns `{items:[{id,current,deviceLabel,signedInAt,expiresAt}]}`. `DELETE /api/account/sessions/:id` ends one owned session. `DELETE /api/account/sessions/others` keeps only the current session. `DELETE /api/account/sessions` ends all owned local sessions. Mutations require the authenticated user's CSRF token and exact Origin. Responses contain `{revoked,signedOut}`; revoking the current session clears its cookie. Public handles are domain-separated digests, never browser tokens or stored token hashes. Lists exclude expired or invalidated sessions. Revocations are transactional, recorded in the administration audit (and security log when present), and remove dependent central token bindings. Existing Office capabilities recheck their parent browser session. No schema migration is required.

YourSpace is the authoritative sign-in service (user decision, 18 November 2026). YourWiki keeps its user IDs, document ownership, permission groups and ACLs. This supersedes local YS-01 password/Google sign-in in YourWiki when the integration is enabled.

The OIDC client uses authorization code + S256 PKCE, browser-bound one-use state, nonce and RS256 verification. Exact callback: `https://wiki.ageofsilence.net/api/auth/yourspace/callback`. Sessions carry explicit `(issuer, subject) → Wiki user ID` bindings. Never match accounts by email or username. Existing users retain their Wiki permissions regardless of central role claims. Wiki administrators must authenticate with MFA in YourSpace. A previously unknown, valid central identity creates a local member without group memberships; resource access follows local ACLs. Disabled local records cannot register again.

Configuration: `YOURWIKI_YOURSPACE_ISSUER`, `YOURWIKI_YOURSPACE_CLIENT_ID`, `YOURWIKI_YOURSPACE_CLIENT_SECRET_FILE`. Mount the client secret read-only, owner-only permissions. Enabling SSO revokes old Wiki browser sessions; local login, registration and password reset endpoints return `YOURSPACE_ONLY`. Storage OAuth remains separate and unchanged. Profile/security edits go to YourSpace; Wiki appearance and document permissions stay local.

## Политика входа

Обновите сначала YourSpace, затем YourWiki. Установите в окружении Space максимальную длительность сеанса `YOURSPACE_SESSION_HOURS` (336 часов по умолчанию) и тайм-аут бездействия `YOURSPACE_IDLE_MINUTES` (20 160 минут). Space проверяет пароль, второй фактор и лимиты попыток входа. Wiki ограничивает частоту создания одноразовых запросов OIDC для защиты собственного сервера.

При входе через Space новый сеанс Wiki получает тот же абсолютный срок, что и сеанс Space. Если человек вошёл в Space в 10:00 на два часа и открыл Wiki в 11:30, его сеанс в Wiki завершится в 12:00. Выход из Space, отзыв доступа или истечение тайм-аута бездействия прекращают доступ при следующей проверке. Уже созданные сеансы обновление не продлевает.

При входе через Space параметр `YOURWIKI_SESSION_MAX_HOURS` и прежние настройки входа Wiki не применяются. Запрос изменения настроек сайта с прежними полями отклоняется целиком. В этом случае обновите страницу и сохраните настройки повторно.

В отдельной установке с внешним OIDC сохраняется меньший из двух сроков — сохранённый в базе и `YOURWIKI_SESSION_MAX_HOURS` (от 1 до 720 часов). Space в этой конфигурации не участвует.

### Session contract

During a normal session check, the SDK reports recent interaction as a single flag.
Wiki forwards it to YourSpace userinfo only for Space-managed sessions. Checking a
quiet tab or rotating an access token does not reset the central inactivity timer.

Space puts the original session deadline in the signed ID token as `yourspace_session_expires_at` (Unix seconds), both on code exchange and on refresh. Wiki validates that deadline after signature and claim checks. It ignores deadlines supplied via userinfo. An invalid or expired signed value stops sign-in. Refresh tokens rotate and remain bound to the Space session and account version. Rotation never starts a fresh browser session.

With an older Space release, the compatibility limit is 14 days from the original authentication time when available, otherwise from sign-in to Wiki. Standalone external OIDC keeps the installation's configured limit. Without a refresh token, the local session also ends with the access token. A central check can end any session sooner. Wiki reuses a positive check for less than 30 seconds. A confirmed provider outage starts the existing 30-second grace period, capped by the session deadline.

## Server migration

Use `tools/release/yourspace-migrate-server.ts` against **offline staging copies**, never the active databases. Set `YOURSPACE_MIGRATION_DIR` to a private directory containing `wiki.before.sqlite3` and `space.before.sqlite3`; `YOURSPACE_MIGRATION_SOURCE` points to patched YourSpace source. Supply the existing central data-key file through its normal secret configuration. Optional `mapping.json` contains explicitly approved Wiki-user-ID → existing-Space-ID links. It must never be inferred from names/emails.

The importer preserves compatible PBKDF2 hashes and verified personal Google bindings for newly imported users. Existing central credentials and MFA are not overwritten. Purged users are skipped, disabled users remain disabled. No known registration timestamp exists in the legacy Wiki schema: imported `created_at` remains NULL instead of inventing tenure. Unexpected TOTP formats or identity collisions stop migration. Import receipts make repeat imports idempotent. Google Drive storage credentials are not account-login credentials and are not moved.

Before cutover stop database writers and scheduled backup writers, keep private snapshots of both databases (including WAL if present), encryption keys and deployment configurations. The tool creates `*.staged.sqlite3`, checks both databases and fingerprints Wiki users, groups, ACL-bearing resources, versions, connections and settings. Install both validated staged databases while writers remain stopped. Mount patched source for **all** Wiki runtimes and both YourSpace runtimes so workers/backups understand the new schemas. Start central service before Wiki. If checks fail, restore both database snapshots and previous deployment configurations before resuming writers. Never restore only one half after users start writing again.

## Verification / Проверка

Run Wiki `tools/release/yourspace-login.test.ts` and `yourspace-account-migration.test.ts` (the latter uses the adjacent YourSpace repository). Run `test/oidc.test.ts` in YourSpace and `tools/release/yourspace-first-login.test.ts` in Wiki against that same Space version. Check old-password API returns 403, public options advertise YourSpace, start redirects to the correct issuer/callback, and a real migrated account can sign in and retain groups/permissions. Admins enroll/confirm their own MFA. Test revoked/disabled account, logout, refresh, replay and unavailable provider. Check the login screen at 1440×900 and 390×844. Do not treat seeing the central login page alone as a completed authenticated end-to-end check.

## Production configuration / Настройка продакшена

- Keep the existing installation's `.env`. Use [the example](../.env.example) as a reference. For a fresh install, configure YourSpace before attempting to sign in; an empty issuer offers no local-password fallback.
- Set `YOURWIKI_YOURSPACE_ISSUER` to the canonical YourSpace HTTPS origin, such as `https://space.example.com`, and `YOURWIKI_PUBLIC_URL` to the actual public YourWiki HTTPS origin. Use origins without a path, query, or fragment. YourSpace discovery must advertise the same issuer. The registered callback is the YourWiki origin plus `/api/auth/yourspace/callback`.
- The cutover creates `compose.yourspace-sso.yaml` and adds it to `COMPOSE_FILE`. That override supplies the client ID and mounts the client secret read-only. Keep the override and its release paths when updating. `install.sh` preserves existing additional Compose files and validates them before starting services. If an older override still has a literal issuer, check its value in the resolved configuration. Updating `.env` alone affects overrides that reference the variable.
- Both migration and runtime use the same issuer. Changing it on an already migrated deployment requires coordinating the provider and the stored account bindings. The cutover scripts are for the initial SSO migration. Use the normal deployment workflow for subsequent application updates.

Before deploying, run these read-only commands from the existing YourWiki installation directory:

```sh
docker compose config --quiet
docker compose config --format json | node -e '
const env = JSON.parse(require("node:fs").readFileSync(0, "utf8")).services.web.environment ?? {};
for (const key of ["YOURWIKI_PUBLIC_URL", "YOURWIKI_YOURSPACE_ISSUER", "YOURWIKI_YOURSPACE_CLIENT_ID", "YOURWIKI_YOURSPACE_CLIENT_SECRET_FILE"])
  console.log(key + "=" + (env[key] ?? ""));
'
```

For an SSO deployment, confirm both origins, client ID `yourwiki`, and the container path `/run/secrets/yourspace_client`. Ensure the host secret file exists with mode `0400` and is readable by the web container's UID (10001 in the standard Compose file). After deployment, verify a real authorized sign-in and the existing user's groups and document access.

## Граница ответственности — 19.11.2026

YourSpace отвечает за регистрацию, авторизацию и пароли. YourWiki управляет собственными ролями, группами участников и ACL файлов/папок. Роли YourSpace не повышают права YourWiki автоматически. Приглашения по ссылке в YourWiki удалены; прежняя карточка приглашений в папки больше не является планом реализации.

В YourWiki удалены локальный вход, регистрация, смена/сброс пароля, выдача ссылок регистрации и связанные формы/API. Если YourSpace не настроен, экран объясняет недоступность входа и не предлагает локальный пароль. Настройте SSO и явную привязку subject к локальному пользователю перед первым входом.

Новая миграция заменяет прежние `password_hash` на `!`, удаляет попытки регистрации и ссылки сброса, отзывает старые приглашения и запрещает запись новых хешей. Колонка оставлена только ради совместимости схемы, внешний ключ и ID пользователей не меняются. Смена хеша инвалидирует прежние сессии: после обновления может потребоваться повторный вход через YourSpace. Имеющиеся резервные копии не переписываются.

Первичный перенос учётных записей в YourSpace выполняйте **до** этой миграции, с проверенной остановленной копии старой базы. После удаления хешей повторный запуск допускает существующие import receipts либо явное сопоставление с уже существующим аккаунтом YourSpace. Новые аккаунты не получают выдуманный пароль; для переноса старых credentials нужен снимок до обновления.

Local roles, group membership and resource ACLs remain in YourWiki. Credentials and authentication belong to YourSpace. Wiki invitation and password endpoints/forms have been removed. The appended migration retires stored hashes and old reset/registration capabilities without changing identity bindings or ACLs; existing backups are not rewritten. Complete the initial central-account migration before retiring legacy credentials.

## Первый вход нового участника — 19.11.2026

Первый проверенный вход через YourSpace создаёт запись YourWiki, если `(issuer, subject)` ещё не связан с пользователем. Роль — `member`, пароль — только отключающий маркер `!`, членств в группах нет. Доступ определяется действующими ACL YourWiki. Локальное время регистрации сохраняется отдельно; общий профиль и срок участия в проекте принадлежат YourSpace. Повторные входы не создают дубликаты и не меняют назначенные роли/группы.

Совпадение логина или почты не объединяет аккаунты и не передаёт прежние права: при занятом логине используется отдельный технический логин. Для связи со старой записью нужен явный перенос/сопоставление. Если привязанный пользователь отключён или в корзине, вход отклоняется.

YourWiki запрашивает scope `google_identity`. В актуальном YourSpace разрешите клиенту `yourwiki` scopes `openid`, `profile`, `email`, `groups`, `google_identity` через `setClientScopes` или при регистрации через `allowedScopes`. Скрипт `yourspace-migrate-server.ts` задаёт этот список явно. Старый `yourspace-google-identity.patch` не совместим с текущей политикой scopes и не должен применяться; обновите YourSpace до версии с политикой scopes и контрактом Google identity. Ответ содержит `yourspace_google: {sub, email, email_verified: true}` либо `null`; контактная почта не считается Google-привязкой. Пароли и Google OAuth-токены не передаются. Старая версия провайдера без claim совместима со входом, но не обеспечивает перенос Google-привязки.

Привязка сохраняется после проверки OIDC и соответствия userinfo subject, повторно синхронизируется при входе/проверке сессии. Явная отвязка в YourSpace деактивирует ранее управляемую им привязку в Wiki. Конфликт с другим пользователем не перезаписывается: транзакция откатывается, предлагается обратиться к администратору. Подключение общего Drive как хранилища остаётся отдельной настройкой.

Verification: run `yourspace-login.test.ts`, `yourspace-google-identity.test.ts`, and `yourspace-first-login.test.ts` with `YOURSPACE_SOURCE` pointing to the matching local YourSpace repository. The last test passes a real code/PKCE exchange through both applications and verifies first-login registration, Google identity transfer and an authenticated Wiki session.

## Срочный хотфикс первого входа — 25.11.2026

Неизвестный проверенный OIDC subject создаёт отдельного участника YourWiki без групп и без пароля (`!`). Имя/почта не используются для автоматического присоединения к старому аккаунту. Уже связанный пользователь сохраняет ID и права; отключённые/удалённые аккаунты не восстанавливаются входом. Для автоматически зарегистрированных пользователей общая политика `everyone` сама по себе не открывает документы: доступ появляется после явной персональной выдачи или добавления в группу YourWiki. Существующие участники без такого маркера сохраняют прежнее поведение.

Продовый хотфикс выпущен отдельно от незавершённой WK-01: сохраняет действующие OAuth scopes установленного YourSpace, добавляет миграцию provisioning и не переносит на прод прочие локальные изменения. Проверки: `tools/release/yourspace-provisioning-rights.test.ts`, `tools/release/yourspace-login.test.ts`, `tools/release/yourspace-first-login.test.ts`.

### Устойчивость SSO-режима

В старом продовом `buildApp` регистрация Google продолжала создавать минутный cleanup-таймер, хотя маршруты были заблокированы SSO-хуком. Необработанный `SQLITE_BUSY` из этого таймера завершал процесс и вызывал кратковременный HTTP 502. В SSO-режиме legacy-регистрация не должна ни создаваться, ни регистрировать маршруты/таймеры. Рабочий исходный код уже удаляет этот путь; для старого релиза применён совместимый guard `!options.yourspaceLogin` в отдельном образе `auth-stability-web-20261125`. Регрессионный тест `yourspace-no-legacy-registration-timer.test.ts` принудительно вызывает минутные callbacks с cleanup, выбрасывающим SQLITE_BUSY, и проверяет, что legacy cleanup в SSO вообще не вызывается.

### Привязка Google через YourSpace — 26.11.2026

Личная привязка находится в **YourSpace → Настройки и аккаунт → Google** (`/account`). На сервере Space должны быть заданы `YOURSPACE_GOOGLE_CLIENT_ID` и `YOURSPACE_GOOGLE_CLIENT_SECRET`; в OAuth-клиенте Google разрешён callback `https://space.ageofsilence.net/google/callback` (для другой установки — её origin + `/google/callback`). После изменения окружения пересоздайте контейнер YourSpace. Храните секрет вне репозитория, в конфигурации с правами 0600; токены подключения хранилища Drive для этого не нужны.

Wiki запрашивает scope `google_identity` и принимает только подтверждённую identity из `yourspace_google`, а не редактируемую контактную почту. Привязка синхронизируется при входе и при следующем запросе API после истечения 60-секундного интервала проверки сессии. Отвязка деактивирует управляемую Space identity при такой проверке; это не фоновая мгновенная доставка события. Роли, группы и ACL Wiki не меняются. Подключение общего Drive как хранилища остаётся отдельным.

Сессии, созданные до добавления scope, требуют одного повторного входа в Wiki: обновление токена не расширяет прежние scopes. Проверка `node tools/release/yourspace-first-login.test.ts` проходит через настоящие маршруты привязки/отвязки Space с тестовым ответом Google и проверяет синхронизацию, сохранность локальных прав и отсутствие Google OAuth-токенов в Wiki.

Временная блокировка SQLite во время центральной проверки сессии не означает отзыв входа: синхронизация повторяется с ограниченным бюджетом, затем возвращает `SERVER_BUSY`, сохраняя сессию. Регрессия проверяет как краткую, так и длительную блокировку и последующее восстановление. Права меняются через фактические memberships Wiki; карточка участника передаёт отдельную `baseMembershipRevision`, чтобы открытая ранее форма не перезаписывала более свежие изменения состава группы.
