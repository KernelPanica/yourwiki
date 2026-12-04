# Disposable Wiki document demo

From the repository root, build the current frontend with `npm --prefix apps/web run build`, then run `node tools/demo/wiki-document-demo.mjs`. Open **http://127.0.0.1:43120/demo**. The entry route signs into the synthetic local account automatically and opens the sample document. No manual cookie setup is needed.

The launcher binds only to loopback, uses a temporary SQLite database and blob store, and never contacts production storage. Rename, file information, source/split editing, and autosave use the normal product APIs. Data persists during the launcher process; stop it with Ctrl+C to remove the temporary instance. Restarting creates a fresh sample. Set `WIKI_DEMO_PORT` to choose another local port.

Из корня репозитория соберите интерфейс: `npm --prefix apps/web run build`, затем запустите `node tools/demo/wiki-document-demo.mjs`. Откройте **http://127.0.0.1:43120/demo**: вход в тестовый аккаунт выполняется автоматически. Данные временные, доступны только локально и удаляются после остановки процесса. Переименование, информация о файле, редактор и автосохранение работают через штатные API.
