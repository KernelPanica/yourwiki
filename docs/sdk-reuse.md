# Shared SDK consumers

The web app vendors `@yourworkspace/ui` 1.3.0 and `@yourworkspace/core` 1.0.0. Archive integrity is pinned in apps/web/package-lock.json.

FileCreate uses SDK CreateRecordForm, OptionPicker and Button for the title, format and pending controls. The product owns the draft, CSRF, session fence, abort controller, creation APIs and preview polling. Markdown, Office and graph APIs and inherited folder permissions are unchanged. Failed requests retain the entered title and selected format for retry. The administrative Notice uses SDK Banner while retaining RU/EN messages and the server error code.

The inline folder form in administration/Files.tsx also uses CreateRecordForm, Button and useRecordSubmission, preserving group permissions, trimmed names, reload, cancellation and Escape. Failed requests keep the folder draft. The shared lifecycle suppresses duplicate synchronous submits and prevents replay after successful creation until a new form is explicitly opened. Cancellation restores focus to New folder; session fences prevent requests after sign-out. The browser fixture checks duplicate events on both failed and retried attempts.

The core avatarInitials helper preserves the existing word-initial strategy in SiteHeader. Core isRecord replaces the office bridge's identical object guard; editor protocol validation remains local.

Verification:

- `npm --prefix apps/web run typecheck`
- `npm --prefix apps/web test` includes all-format endpoint, filename and folder permission payload checks.
- `node tools/release/test-sdk-file-create.mjs` runs a temporary local browser fixture: keyboard picker, authenticated POST payload, retained draft on failure, disabled pending controls, preview navigation and mobile width. It also checks folder payloads, retry, pending cancellation, successful reload and Escape.
- `npm --prefix apps/web run build`

The browser fixture needs permission to bind a loopback port and launch Chromium. It does not require production credentials or modify production data.

Remaining candidates include process text editing in Onboarding.tsx (also present in YourDash), and preview dialogs in HistoryPanel.tsx. These have product-specific permission, focus and editor lifecycles; sharing presentation should preserve these adapters.
