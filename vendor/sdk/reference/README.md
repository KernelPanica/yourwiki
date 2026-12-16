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
- [Подключить страницу входа через YourSpace или провайдера организации](provider-login.tsx) — ProviderLoginPage, safeLoginReturn, localLoginReturn
- [Выдать, проверить и отозвать внешний ключ API](api-keys.ts) — createApiKeyService, ApiKeyRecord
- [Настроить поведение модального окна и сообщений](confirm-action.tsx) — mountDialog, submissionGuard, noticeRole

