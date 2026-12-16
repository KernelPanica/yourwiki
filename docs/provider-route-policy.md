# Provider route checks

Source delivery, source sync, Google discovery and Google import routes share this order:

1. Authenticate a current workspace session.
2. For mutations, require the configured Origin and that session's CSRF proof.
3. Check authorization: existing document visibility and write rights, or the Google administration giga role and actor-owned job handle.
4. Validate operation inputs, including query keys, content type, body and route schemas.

The route `onRequest` guard runs before Fastify parses bodies or validates schemas. Missing authentication therefore takes priority over malformed JSON or schema errors; CSRF takes priority over insufficient privileges; authorization takes priority over invalid query/body fields. The handler repeats current session and authorization checks after parsing, so revocation during request admission cannot authorize a mutation. Existing service checks remain in place.

Read requests do not acquire a new Origin/CSRF requirement. Existing hidden, unpublished, trashed and cutover document rules still apply. Readable documents without write rights return `ACCESS_DENIED` for mutations; inaccessible documents and another administrator's actor-scoped jobs remain `NOT_FOUND`. Malformed job handles remain operation inputs and retain their existing invalid-request handling. Service state checks, revisions, limits and Google connection/destination rules remain authoritative.

Error status codes, the standard `code/messageKey/fieldErrors/retryable/operationId/recoveryActions/requestId` envelope and provider retry headers are unchanged. Authorized callers still receive ordinary parser/media/body-limit errors for invalid requests. URL routing failures before a route is matched are outside these route guards.

Discovery cancellation is an explicit POST to `/api/admin/google/discovery/:id/cancel` with Origin, CSRF and JSON `{}`. Extra query/body fields are rejected. Reading status or reconciliation does not cancel persisted work.

Focused HTTP tests exercise all four actual route families with simultaneous session, origin/CSRF, authorization and input failures, plus schema precedence, read visibility, job ownership, cancellation and session revocation during parsing. They use a disposable SQLite workspace and local blob store; they do not call Google or change a running installation.
