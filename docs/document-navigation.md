# File paths / Путь к файлу

The path above an open file starts with **Files**, continues through folders you can access, and ends with the current file name. Select Files to return to the library, or select a folder to open its contents. Folder links support opening in a new tab and can be bookmarked as `/folders/<encoded-folder-id>`. The current file name identifies the open file.

Путь над открытым файлом начинается с **Файлы**, содержит доступные вам папки и заканчивается названием файла. Нажмите «Файлы», чтобы вернуться в библиотеку, или название папки, чтобы открыть её содержимое. Ссылку на папку можно открыть в новой вкладке или сохранить в закладках: `/folders/<encoded-folder-id>`. Последнее название обозначает открытый файл.

## API

`GET /api/documents/:id` and `GET /api/documents/:id/view` include `breadcrumbs` on the document object: an ordered array of `{id, title}` for readable folder ancestors, from the highest folder to the immediate parent. Root files return an empty array. Folder names and IDs are filtered by the current user's read access; unreadable ancestors are omitted. The document's own access check still applies.

`GET /api/library?parent=<folder-id>` lists a readable folder's contents and returns the same authorized ancestry including the folder itself. Missing, unreadable, trashed, and non-folder parents return `404`. The library root is `GET /api/library`.

`GET /api/documents/:id` и `GET /api/documents/:id/view` возвращают в объекте документа `breadcrumbs`: массив `{id, title}` от верхней доступной папки до родительской папки файла. Для файла в корне массив пуст. Недоступные пользователю папки исключаются без передачи их названий и ID. Доступ к самому документу проверяется отдельно.

`GET /api/library?parent=<folder-id>` возвращает содержимое доступной папки и её доступных предков, включая саму папку. Несуществующая, недоступная, удалённая папка или ID документа возвращает `404`. Корень библиотеки: `GET /api/library`.

Verification: `node --test tools/release/document-breadcrumbs.test.ts`.

## Fullscreen keyboard controls / Клавиатура в полном экране

Full screen keeps Tab and Shift+Tab inside the document workspace. Escape exits fullscreen and returns focus to the control that opened it. File information opens above the document without moving the text; Escape closes it and restores focus.

В полном экране Tab и Shift+Tab перемещают фокус внутри документа. Escape закрывает полный экран и возвращает фокус на кнопку открытия. Информация о файле открывается поверх документа без сдвига текста; Escape закрывает её и возвращает фокус.

Regression: `tests/acceptance/specs/wiki-redesign.spec.mjs` uses a local published document fixture and verifies rename with a stable URL, information without layout shift, split editing, autosave after reload, and keyboard focus.
