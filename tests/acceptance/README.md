# Local card acceptance (Playwright)

Run only when explicitly requested. Creating this package and `--list` do not launch a browser or contact the application. No application server, login or browser is started automatically.

This suite inventories all 63 source cards from `evidence/card-acceptance/cards.json`. `manifest.json` maps every acceptance criterion and demo to a discoverable test, pending runtime evidence; YT-06:AC7 has an opt-in executable scenario and remaining criteria explicitly skip with missing prerequisites. Supplemental checks in `specs/local.spec.mjs` exercise real routes, and are **partial evidence only**: they do not turn the mapped card criteria into passes. Passing counts must always be read alongside skipped counts. Static source findings are not runtime acceptance.

From repository root:

```sh
npm --prefix tests/acceptance ci --ignore-scripts
npm --prefix tests/acceptance run validate
npm --prefix tests/acceptance run list
```

For a later explicitly requested browser run, install a matching browser if needed (`cd tests/acceptance && npx playwright install chromium`), start the products using their own READMEs, then:

```sh
npm --prefix tests/acceptance test -- --grep @smoke
npm --prefix tests/acceptance test
```

Default origins: Wiki `http://127.0.0.1:3100`, Space `http://127.0.0.1:3200`, Task `http://127.0.0.1:3000`. Set `ACCEPTANCE_WIKI_URL`, `ACCEPTANCE_SPACE_URL`, `ACCEPTANCE_TASK_URL` to the actual loopback origins. Only localhost, 127.0.0.1 and ::1 HTTP(S) origins are accepted. Browser external HTTP(S) requests are blocked; public API requests disable redirects. Local services themselves must use test integrations and never production Google Drive, mail, webhooks or model endpoints.

For authenticated checks create **separate test users**, an `acceptance-<run>` Wiki folder and Task space/board/tickets. Copy `fixtures/example.json` to gitignored `fixtures/local.json` and replace IDs/titles. Save local logged-in Playwright storage state at `.private/storage-state.json` (gitignored). Cookies are host-scoped rather than port-scoped: use the same local host consistently and product-distinct cookie names. Perform OAuth consent and MFA manually only with dedicated local identities; this suite does not automate provider credentials. Never commit state or credentials.

Both mutation tests are opt-in:

```sh
ACCEPTANCE_ALLOW_MUTATIONS=1 npm --prefix tests/acceptance test -- --grep @mutation
```

The Task test requires a dedicated user ID, isolated space ID, ticket key and `acceptance-...` namespace under `mutation` in local fixtures. It verifies identity, space and title prefix before changing title, verifies a stale version receives 409 without overwriting, then restores the original title with the current version. It leaves genuine history events; cleanup failure fails the test and requires manual review. Do not point it at everyday work tickets. The Wiki preferences test additionally requires wikiMutationUserId, checks language/TUI persistence through reload, and restores preferences in a finally block. No deletion, migration, rclone, external provider write or production action is included.

Each run creates `.private/runs/<timestamp>/results.json`, test attachments, failure screenshots and retained failure traces; HTML report is `.private/report`. `npm run report` opens it only on explicit invocation. These artifacts can contain private document text/session details: keep local and inspect/redact before sharing. Acceptance criteria stay pending until exact runtime assertions and independent expected fixtures replace their skips. WK-01 requires a disposable Drive/OnlyOffice/rclone rehearsal (OnlyOffice replaces the source card’s Collabora); integrations, recovery/load tests, human usability and post-base features state their prerequisites in each skip.

`npm run inventory` regenerates the committed manifest; `npm run validate` checks it matches the source without using Playwright or the network. The pinned Playwright version matches the installed local playwright-core 1.65.1. No browser execution was performed while preparing the package.

Current inventory: 13 executable checks (including the exact YT-06:AC7 version-conflict criterion), 412 explicit pending criterion/demo entries, 425 discovered tests total. None have runtime results. `replay-plans.json` contains 63 source-backed card plans with product-specific fixture boundaries, ordered demo actions, exact criterion assertions and evidence requirements; regenerate with `npm run plans`. These plans document remaining manual/integration work and do not count as executable browser scenarios.

Для изолированного прогона только новых сценариев Wiki используйте `npm --prefix tests/acceptance run test:wiki` после сборки веб-клиента. Временные базы и документы создаются тестами. Результаты и пределы покрытия описаны в [отчёте WK](../../evidence/wk/README.md).
