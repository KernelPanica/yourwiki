# SDK в yourwiki

Справочник собран для зависимостей этого продукта. В каталоге перечислены публичные импорты и типы совпадающих версий.

[Каталог экспортов](sdk-catalog.json) · [Механизмы SDK](mechanisms.md) · [Памятка администратору](../../../docs/admin-api-access.md)

- [Создать или изменить запись, удержать черновик и повторить запрос](create-ticket.tsx) — CreateRecordForm, OptionPicker, useRecordSubmission
- [Показать список с поиском, фильтрами и состояниями загрузки](searchable-list.tsx) — CollectionView, usePagination, Pagination
- [Подтвердить удаление с отменой и повторной попыткой](confirm-action.tsx) — ConfirmAction
- [Собрать оболочку страницы и показать ошибку с действием](list-page.tsx) — AppShell, ListPage, Banner
- [Редактировать Markdown и видеть результат рядом](markdown-field.tsx) — MarkdownEditor
- [Показать имя и инициалы в серверном HTML](account-label.ts) — avatarInitials, html
- [Проверить структуру входящего сообщения](read-event.ts) — isRecord
- [Сохранить вложение через провайдер и получить размер](store-attachment.ts) — LocalStorage
- [Показать путь к документу или пространству](breadcrumbs.tsx) — Breadcrumbs
- [Собрать шапку документа, профиля или списка](object-heading.tsx) — ObjectHeader
- [Кэшировать публичные серверные метаданные с чтением из источника при отказе кэша](public-metadata-cache.ts) — createPublicCache
- [Собрать верхнюю панель с переключением продуктов, аватаром, меню профиля и выходом](top-bar.ts) — renderTopBar, renderProductSwitcher, renderProfileMenu, renderAvatar, renderLogout, bindShellMenu
- [Подключить страницу входа через YourSpace или провайдера организации](provider-login.tsx) — ProviderLoginPage, safeLoginReturn, localLoginReturn
- [Выдать, проверить и отозвать внешний ключ API](api-keys.ts) — createApiKeyService, ApiKeyRecord
- [Добавить локальное управление API-ключами на /API и /api](manage-local-api-keys.mjs) — apiKeyPagePaths, renderApiKeyManagement, submitApiKeyForm, apiKeyRevokeRedirect
- [Собрать CSS с выбранной темой установки](installation-css.mjs) — compileInstallationCss, apiKeyPaletteModule
- [Найти участника справочника по имени, нику или логину](directory-search.mjs) — directorySearch
- [Настроить поведение модального окна и сообщений](confirm-action.tsx) — mountDialog, submissionGuard, noticeRole
- [Прочитать ошибку API в общем формате клиента](api-error.mjs) — decodeApiError
- [Предупредить о сбое SSO и дать скопировать открытый черновик](session-warning.ts) — startSessionHeartbeat, freezeSessionDrafts
- [Отправить запрос из веб-приложения или отдельного клиента](client-transport.mjs) — createWorkspaceClient, RequestTransport
- [Прочитать категорию карточки для отчёта активности](activity-contract.mjs) — activityHeader, activityVersion, readActivityVersion, isWorkCategory
- [Сверить историю миграций PostgreSQL с поставкой](postgres-migrations.mjs) — checksumMigrations, appliedPrefix

