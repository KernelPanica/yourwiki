// Disposable loopback evidence: real Wiki backend and editors, synthetic Russian documents only.
import { mkdtemp, rm, mkdir, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { BlobStore } from "../../apps/server/src/storage/blobs.ts";
import { openDatabase } from "../../apps/server/src/database.ts";
import { buildApp } from "../../apps/server/src/app.ts";
import { createSession } from "../../apps/server/src/auth/sessions.ts";
import { JobQueue } from "../../apps/server/src/jobs.ts";
import { DocumentService } from "../../apps/server/src/documents.ts";
import { chromium, expect } from "@playwright/test";
const output = process.env.WIKI_ARTIFACT;
if (!output)
  throw Error(
    "Set WIKI_ARTIFACT to a new evidence directory. Existing evidence is never overwritten.",
  );
await mkdir(output, { recursive: false });
const phase = process.env.WIKI_PHASE || "after";
const webRoot =
  process.env.WIKI_WEB_ROOT ||
  new URL("../../apps/web/dist/", import.meta.url).pathname;
const origin = "http://127.0.0.1:43189";
const titles = [
  "Проверка сборки на Android.md",
  "Правила вёрстки.md",
  "Как мы работаем.md",
  "Настройка проекта.md",
  "Подготовка к плейтесту.md",
  "План плейтеста.md",
  "Порядок выпуска версии.md",
  "Настройки звука.md",
  "Управление.md",
  "Тестовые устройства.md",
  "Как сообщить об ошибке.md",
  "Словарь команды.md",
  "Список локализаций.md",
  "Настройка контроллера.md",
  "Первый запуск.md",
  "Новая сборка.md",
  "Критерии готовности.md",
];
const source =
  "# Проверка сборки на Android\n\nПеред выпуском проверяем установку, сохранения и основные сценарии. Эта инструкция подготовлена для вымышленного учебного проекта.\n\n## Подготовка\n\n- Установите новую сборку на тестовое устройство.\n- Проверьте запуск без подключения к сети.\n- Сохраните номер версии в отчёте о проверке.\n\n## Сохранения и настройки\n\nОткройте сохранение предыдущей версии. Убедитесь, что прогресс, выбранный язык и настройки звука сохранились после обновления.\n\n## Критерии готовности\n\n| Сценарий | Ожидаемый результат |\n| --- | --- |\n| Первый запуск | Открывается главный экран |\n| Перезапуск | Настройки остаются прежними |\n| Обновление | Сохранение доступно |\n\nЕсли проверка не пройдена, приложите шаги воспроизведения и номер сборки к задаче.\n";
const edited =
  source +
  "\n## Результат проверки\n\nУстановка и повторный запуск проверены. Настройки звука и выбранный язык сохранены.\n";
const directory = await mkdtemp("/tmp/wiki-studio-evidence-");
let db, app, browser;
const findings = [];
try {
  const storage = await BlobStore.open(directory);
  db = await openDatabase(":memory:");
  await db.exec(
    `INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('studio','studio','Проверяющий макета','!','member'); INSERT INTO groups(id,name) VALUES('studio-group','Учебная команда'); INSERT INTO memberships VALUES('studio','studio-group');`,
  );
  const ids = [];
  for (const [index, title] of titles.entries()) {
    const text =
      index === 0
        ? source
        : "# " +
          title.replace(/\.md$/, "") +
          "\n\nРабочая памятка вымышленной учебной команды.\n\n## Порядок работы\n\nОбсудите результат проверки и обновите инструкцию перед следующей сборкой.\n";
    const service = new DocumentService(db, storage),
      doc = await service.create(
        {
          localOnly: true,
          userId: "studio",
          groupId: "studio-group",
          parentId: null,
          title,
          format: "md",
        },
        (async function* () {
          yield Buffer.from(text);
        })(),
      );
    ids.push(doc.documentId);
    const artifact = await storage.put(
      (async function* () {
        yield Buffer.from(
          "<h1>" +
            title.replace(/\.md$/, "") +
            "</h1><p>Учебная инструкция.</p>",
        );
      })(),
      { maxBytes: 4096 },
    );
    const claim = await new JobQueue(db).claim(
      Date.now(),
      30000,
      "preview.prepare",
    );
    await service.publish(claim, {
      schemaVersion: 1,
      documentId: doc.documentId,
      revision: 1,
      sourceDigest: doc.blob.digest,
      converterVersion: "preview-v2",
      kind: "document",
      primary: "index.html",
      artifacts: [{ ...artifact, name: "index.html", mimeType: "text/html" }],
    });
  }
  await db.exec(
    `INSERT INTO users(id,username,display_name,password_hash) VALUES('private-owner','private-owner','Private fixture','!'); INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('fixture-admin','fixture-admin','Fixture administrator','!','giga'); INSERT INTO groups(id,name) VALUES('private-group','Private'); INSERT INTO memberships VALUES('private-owner','private-group'),('fixture-admin','studio-group');`,
  );
  const privateDoc = await new DocumentService(db, storage).create(
    {
      localOnly: true,
      userId: "private-owner",
      groupId: "private-group",
      parentId: null,
      title: "Недоступный документ.md",
      format: "md",
    },
    (async function* () {
      yield Buffer.from("# Private fixture");
    })(),
  );
  await db
    .prepare("UPDATE resources SET user_policies=? WHERE id=?")
    .run(JSON.stringify({ studio: { read: true, write: false } }), ids[16]);
  app = await buildApp({
    database: db,
    storage,
    publicUrl: origin,
    webRoot: resolve(webRoot),
    siteProductsOrigin: origin,
    siteProducts: {
      fetch: async () =>
        Response.json({
          products: process.env.WIKI_TASK_BASE
            ? [
                {
                  id: "yourtask",
                  name: "YourTask",
                  url: process.env.WIKI_TASK_BASE,
                  logo: origin + "/static/task.svg",
                  description: { ru: "Задачи", en: "Tasks" },
                },
              ]
            : [],
        }),
    },
  });
  app.get("/task/link-document", async (_request, reply) =>
    reply
      .type("text/html")
      .send(
        '<meta charset="utf-8"><h1>Локальная проверка передачи ссылки</h1>',
      ),
  );
  await app.listen({ host: "127.0.0.1", port: 43189 });
  const session = await createSession(db, "studio");
  const seedSession = await createSession(db, "fixture-admin");
  const headers = {
    cookie: "yourwiki_v2_session=" + seedSession.token,
    origin,
    "x-csrf-token": seedSession.csrf,
    "content-type": "application/json",
  };
  for (const name of ["Геймдизайн", "Интерфейс"]) {
    const result = await app.inject({
      method: "POST",
      url: "/api/folders",
      headers,
      payload: { name, parentId: null, groupId: "studio-group" },
    });
    if (result.statusCode >= 400)
      throw Error("Synthetic folder creation failed: " + result.statusCode);
  }
  for (const [index, id] of ids.entries())
    await db
      .prepare(
        "INSERT INTO document_visits(user_id,document_id,opened_at) VALUES(?,?,?)",
      )
      .run("studio", id, Date.now() - index * 1000);
  browser = await chromium.launch({
    executablePath: "/usr/bin/chromium",
    headless: true,
    args: ["--no-sandbox"],
  });
  for (const width of [1440, 390]) {
    const editedForViewport =
      edited +
      (width === 390
        ? "\nПроверка выполнена в мобильном режиме.\n"
        : "\nПроверка выполнена в широком окне.\n");
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      locale: "ru-RU",
      colorScheme: "light",
      reducedMotion: "reduce",
    });
    try {
      await context.addCookies([
        { name: "yourwiki_v2_session", value: session.token, url: origin },
      ]);
      await context.addInitScript(
        ({ ids, phase, privateId }) => {
          localStorage.setItem(
            "yourwiki.preferences",
            JSON.stringify({
              language: "ru",
              theme: "light",
              animations: false,
            }),
          );
          if (phase === "after")
            localStorage.setItem(
              "yourwiki.personal-pins.studio",
              JSON.stringify([
                ids[0],
                privateId,
                ids[1],
                "missing-reference",
                ids[2],
              ]),
            );
        },
        { ids, phase, privateId: privateDoc.documentId },
      );
      const page = await context.newPage();
      page.setDefaultTimeout(10000);
      const errors = [];
      const metadataRequests = [];
      const individualRequests = [];
      let intentSourceWrites = 0;
      page.on("request", (request) => {
        const url = new URL(request.url());
        if (
          ["PUT", "PATCH"].includes(request.method()) &&
          /\/api\/documents\/[^/]+\/text$/.test(url.pathname)
        )
          intentSourceWrites++;
        if (url.pathname === "/api/document-metadata")
          metadataRequests.push(request.url());
        if (/^\/api\/documents\/[^/]+$/.test(url.pathname))
          individualRequests.push(request.url());
      });
      page.on("pageerror", (error) => errors.push(error.message));
      async function stable() {
        await page.evaluate(() => document.fonts.ready);
        await page
          .locator("body")
          .click({ position: { x: width - 4, y: 890 } })
          .catch(() => {});
        await page.waitForTimeout(300);
      }
      async function shot(name) {
        if (process.env.WIKI_MENU_ONLY) return;
        await stable();
        await page.screenshot({
          path: output + "/" + name + "-" + width + ".png",
        });
        if (
          await page.evaluate(
            () => document.documentElement.scrollWidth > innerWidth,
          )
        )
          throw Error("Page horizontal overflow: " + name + " " + width);
      }
      await page.goto(origin);
      await expect(page.locator(".file-tree-row")).toHaveCount(19);
      await page.waitForTimeout(1000);
      if (
        await page.getByRole("button", { name: "Пропустить тур" }).isVisible()
      )
        await page.getByRole("button", { name: "Пропустить тур" }).click();
      if (phase === "after") {
        await expect(page.locator(".wiki-pinned a")).toHaveCount(3);
        await expect.poll(() => metadataRequests.length).toBe(1);
        expect(individualRequests).toHaveLength(0);
        await page.evaluate(() => {
          window.dispatchEvent(
            new StorageEvent("storage", { key: "unrelated-preference" }),
          );
          window.dispatchEvent(
            new CustomEvent("yourwiki:navigate", { detail: location.pathname }),
          );
        });
        await page.waitForTimeout(200);
        expect(metadataRequests).toHaveLength(1);
        const large = [
          ...ids.slice(0, 3),
          privateDoc.documentId,
          ...Array.from(
            { length: 196 },
            (_, i) => "00000000-0000-4000-8000-" + String(i).padStart(12, "0"),
          ),
        ];
        await page.evaluate((large) => {
          localStorage.setItem(
            "yourwiki.personal-pins.studio",
            JSON.stringify(large),
          );
          window.dispatchEvent(
            new StorageEvent("storage", {
              key: "yourwiki.personal-pins.studio",
            }),
          );
        }, large);
        await expect.poll(() => metadataRequests.length).toBe(3);
        await expect(page.locator(".wiki-pinned a")).toHaveCount(3);
        for (const url of metadataRequests)
          expect(
            new URL(url).pathname.length + new URL(url).search.length,
          ).toBeLessThan(6200);
        console.log(
          "PASS metadata",
          width,
          "initial=1; unrelated/duplicate=0; 200 pins=2; individual=0; non-readable hidden",
        );
      }
      if (phase === "after")
        await expect(page.locator(".wiki-create-options")).toHaveCount(0);
      if (phase === "after") {
        const summary = page
          .locator(
            '.file-tree-row[data-kind="document"] .wiki-row-menu>summary',
          )
          .first();
        await summary.click();
        const menu = page
          .locator('.file-tree-row[data-kind="document"] .wiki-row-menu[open]')
          .first();
        const rowId = await menu.evaluate(
          (e) => e.closest("li").dataset.resourceId,
        );
        const task = menu.getByRole("link", {
          name: "Связать с задачей",
          exact: true,
        });
        if (process.env.WIKI_TASK_BASE) {
          await expect(task).toBeVisible();
          const url = new URL(await task.getAttribute("href"));
          expect(url.searchParams.get("url")).toBe(
            origin + "/documents/" + rowId,
          );
          expect([...url.searchParams.keys()]).toEqual(["url"]);
          expect(url.hash).toBe("");
          expect(await task.getAttribute("rel")).toBe("noopener noreferrer");
          await page.screenshot({
            path: output + "/document-actions-" + width + ".png",
          });
          const popupEvent = page.waitForEvent("popup");
          await task.click();
          const popup = await popupEvent;
          await popup.waitForURL(url.href);
          await expect(popup.getByRole("heading")).toHaveText(
            "Локальная проверка передачи ссылки",
          );
          await popup.close();
          await summary.click();
        } else await expect(task).toHaveCount(0);
        await expect(
          menu.getByRole("link", { name: "Открыть", exact: true }),
        ).toBeVisible();
        await menu
          .getByRole("link", { name: "Информация о файле", exact: true })
          .click();
        await expect(
          page.getByRole("dialog", { name: "Информация о файле" }),
        ).toBeVisible();
        await page
          .getByRole("button", { name: "Закрыть информацию о файле" })
          .click();
        await page.goBack();
        await expect(page.locator(".file-tree-row")).toHaveCount(19);
        await summary.click();
        await menu
          .getByRole("link", { name: "Переименовать", exact: true })
          .click();
        await expect(
          page.getByRole("textbox", { name: "Название файла", exact: true }),
        ).toBeFocused();
        await page.keyboard.press("Escape");
        await page.goBack();
        await expect(page.locator(".file-tree-row")).toHaveCount(19);
        await summary.click();
        await menu
          .getByRole("link", { name: "Открыть в редакторе", exact: true })
          .click();
        await expect(
          page.locator('.cm-content[contenteditable="true"]'),
        ).toBeFocused();
        await page.goBack();
        await expect(page.locator(".file-tree-row")).toHaveCount(19);
        await summary.click();
        await menu
          .getByRole("button", { name: "Открепить у себя", exact: true })
          .click();
        await expect(page.locator(".wiki-pinned a")).toHaveCount(2);
        await summary.click();
        await menu
          .getByRole("button", { name: "Закрепить у себя", exact: true })
          .click();
        await expect(page.locator(".wiki-pinned a")).toHaveCount(3);
        const readOnlyMenu = page.locator(
          'li[data-resource-id="' + ids[16] + '"] .wiki-row-menu',
        );
        await readOnlyMenu.locator("summary").click();
        await expect(
          readOnlyMenu.getByRole("link", {
            name: "Переименовать",
            exact: true,
          }),
        ).toHaveCount(0);
        await expect(
          readOnlyMenu.getByRole("link", {
            name: "Открыть в редакторе",
            exact: true,
          }),
        ).toHaveCount(0);
        await page.goto(origin + "/documents/" + ids[16] + "#wiki-action=edit");
        await expect(page.locator(".markdown-preview")).toHaveAttribute(
          "aria-busy",
          "false",
        );
        await expect(
          page.locator('.cm-content[contenteditable="true"]'),
        ).toHaveCount(0);
        await expect(
          page
            .locator(".markdown-workspace")
            .getByRole("button", { name: "Редактировать", exact: true }),
        ).toHaveCount(0);
        await page.goto(origin);
        await expect(page.locator(".file-tree-row")).toHaveCount(19);
        expect(intentSourceWrites).toBe(0);
        console.log(
          "PASS document actions",
          width,
          process.env.WIKI_TASK_BASE
            ? "connected local popup"
            : "unconnected action absent",
          "real info/rename/editor intents",
        );
      }
      await shot("files");
      const fullHeight = Math.max(
        900,
        Math.ceil(
          await page
            .locator(".file-tree-row")
            .last()
            .evaluate((e) => e.getBoundingClientRect().bottom),
        ) + 80,
      );
      await page.setViewportSize({ width, height: fullHeight });
      await expect(page.locator(".file-tree-row").last()).toBeInViewport({
        ratio: 1,
      });
      if (!process.env.WIKI_MENU_ONLY)
        await page.screenshot({
          path: output + "/files-full-" + width + ".png",
        });
      await page.setViewportSize({ width, height: 900 });
      if (phase === "after" && width === 390) {
        await page.getByRole("button", { name: "Открыть навигацию" }).click();
        await expect(page.locator(".wiki-pinned a")).toHaveCount(3);
        if (!process.env.WIKI_MENU_ONLY)
          await page.screenshot({ path: output + "/navigation-390.png" });
        await page
          .locator(".wiki-recent .wiki-nav-scroll")
          .evaluate((e) => (e.scrollTop = e.scrollHeight));
        await expect
          .poll(() =>
            page
              .locator(".wiki-recent .wiki-nav-scroll")
              .evaluate((e) => e.scrollTop),
          )
          .toBeGreaterThan(0);
        await page.getByRole("button", { name: "Закрыть навигацию" }).click();
      }
      await page.goto(origin + "/documents/" + ids[0]);
      const editor = page.locator(".markdown-workspace");
      await expect(editor).toBeVisible();
      if (phase === "after" && width === 1440) {
        const current = page.locator('.wiki-nav-scroll a[aria-current="page"]').first();
        await expect(current).toBeVisible();
        const usesPalette = await current.evaluate((a) => {
          const ref = document.createElement('span');
          ref.style.cssText = "background:var(--yw-sel);color:var(--yw-ink)";
          a.append(ref);
          const actual = getComputedStyle(a), expected = getComputedStyle(ref);
          const matches = actual.color === expected.color && actual.backgroundColor === expected.backgroundColor;
          ref.remove();
          return matches;
        });
        expect(usesPalette).toBe(true);
      }
      if (
        await page
          .getByRole("button", { name: "Выключить подсказки", exact: true })
          .isVisible()
      )
        await page
          .getByRole("button", { name: "Выключить подсказки", exact: true })
          .click();
      await expect(page.locator(".markdown-preview")).toHaveAttribute(
        "aria-busy",
        "false",
      );
      await expect(page.locator(".markdown-preview h1")).toBeVisible();
      await shot("markdown-read");
      if (phase === "after") {
        await page
          .getByRole("button", { name: "Информация о файле", exact: true })
          .click();
        await expect(
          page.getByRole("dialog", { name: "Информация о файле" }),
        ).toBeVisible();
        await expect(page.locator(".document-header-actions > summary")).toHaveCount(0);
        await page.screenshot({
          path: output + "/file-information-" + width + ".png",
        });
        await page.evaluate(
          () => (document.documentElement.dataset.theme = "dark"),
        );
        await page.screenshot({
          path: output + "/file-information-dark-" + width + ".png",
        });
        await page.evaluate(
          () => (document.documentElement.dataset.theme = "light"),
        );
        await page
          .getByRole("button", { name: "Закрыть информацию о файле" })
          .click();
        await expect(
          page.getByRole("button", { name: "Информация о файле", exact: true }),
        ).toBeFocused();
        await page.keyboard.press("Enter");
        await expect(page.getByRole("dialog", { name: "Информация о файле" })).toBeVisible();
        await page.keyboard.press("Escape");
      }

      await editor
        .getByRole("button", { name: "Редактировать", exact: true })
        .click();
      const content = page.locator(".cm-content[contenteditable=true]");
      await expect(content).toBeVisible();
      await content.fill(editedForViewport);
      await content.press("Control+s");
      await expect
        .poll(async () => {
          const result = await page.request.get(
            origin + "/api/documents/" + ids[0] + "/text",
          );
          return (await result.json()).source;
        })
        .toBe(editedForViewport);
      await content.press("Control+Home");
      await shot("markdown-edit");
      await editor.getByRole("button", { name: "Готово", exact: true }).click();
      await expect(page.locator(".markdown-preview")).toHaveAttribute(
        "aria-busy",
        "false",
      );
      await expect(page.locator(".markdown-preview")).toContainText(
        "Результат проверки",
      );
      await page.goto(origin);
      await expect(page.locator(".file-tree-row")).toHaveCount(19);
      await page.evaluate(
        () => (document.documentElement.dataset.theme = "dark"),
      );
      await shot("files-dark");
      if (phase === "after") {
        await context.addCookies([
          {
            name: "yourwiki_v2_session",
            value: seedSession.token,
            url: origin,
          },
        ]);
        await page.goto(origin);
        await expect(page.locator(".file-create-trigger")).toBeVisible();
        await page.waitForTimeout(1000);
        if (
          await page.getByRole("button", { name: "Пропустить тур" }).isVisible()
        )
          await page.getByRole("button", { name: "Пропустить тур" }).click();
        await expect(page.locator(".wiki-pinned a")).toHaveCount(0);
        await page.locator(".wiki-create-options>summary").click();
        await expect(
          page.getByRole("button", { name: "Новая папка", exact: true }),
        ).toBeVisible();
        await expect(page.locator(".file-upload")).toBeVisible();
        await page.screenshot({
          path: output + "/create-menu-" + width + ".png",
        });
        await page.evaluate(
          () => (document.documentElement.dataset.theme = "dark"),
        );
        await page.screenshot({
          path: output + "/create-menu-dark-" + width + ".png",
        });
        await page.evaluate(
          () => (document.documentElement.dataset.theme = "light"),
        );
        await page.keyboard.press("Escape");
        await page.locator(".wiki-create-options>summary").click();
        await page
          .getByRole("button", { name: "Новая папка", exact: true })
          .click();
        await expect(page.locator(".wiki-create-options")).not.toHaveAttribute(
          "open",
          "",
        );
        await expect(
          page.getByRole("textbox", { name: "Название папки" }),
        ).toBeVisible();
        await page
          .getByRole("button", { name: "Отменить", exact: true })
          .click();
        await expect(
          page.locator(".wiki-create-options>summary"),
        ).toBeFocused();
        await page.keyboard.press("Enter");
        const chooserPromise = page.waitForEvent("filechooser");
        await page.locator(".file-upload").click();
        const chooser = await chooserPromise;
        await expect(page.locator(".wiki-create-options")).not.toHaveAttribute(
          "open",
          "",
        );
        await chooser.setFiles([]);
        await page.locator(".file-create-trigger").click();
        const formatPicker = page.locator('.file-create [role="combobox"]');
        await expect(formatPicker).toBeVisible();
        await formatPicker.click();
        await expect(
          page.locator('.file-create [role="option"]').first(),
        ).toBeVisible();
      }
      findings.push({
        width,
        phase,
        checks: [
          "19 actual folder/file rows",
          "Markdown read fully rendered",
          "CodeMirror edit saved and GET source matched",
          "Done returned to rendered preview",
          "no horizontal page overflow",
        ],
        pageErrors: errors,
        initialMetadataRequests: phase === "after" ? 1 : undefined,
        largePinBatchRequests: phase === "after" ? 2 : undefined,
        initialIndividualRequests: phase === "after" ? 0 : undefined,
      });
      if (errors.length) throw Error("Browser errors: " + errors.join("; "));
      console.log(
        "PASS",
        phase,
        width,
        "real read/edit/save, 19 file rows, geometry",
      );
    } finally {
      await context.close();
    }
  }
  await writeFile(
    output + "/results.json",
    JSON.stringify(
      {
        phase,
        webRoot: resolve(webRoot),
        backend: "current local app with disposable synthetic data",
        findings,
      },
      null,
      2,
    ),
  );
} finally {
  await browser?.close();
  await app?.close();
  await db?.close();
  await rm(directory, { recursive: true, force: true });
}
