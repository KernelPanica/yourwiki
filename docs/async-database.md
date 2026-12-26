# Asynchronous database operations

The server database facade returns promises from statement `get`, `all`, `run`,
`iterate`, `exec`, `pragma`, opening and closing operations. `prepare` remains
synchronous. Await every operation, including session and API-key services and
permission callbacks. `iterate` resolves to an array; use an awaited array or
`for await` rather than iterating the promise.

Use `await transaction(db, async () => { ... })` for writes and
`await readTransaction(db, async () => { ... })` for consistent reads. Never send
explicit transaction SQL through the PostgreSQL facade. Its native pool transport
leases one connection for the complete callback and uses nested savepoints.
Writable transactions retain the workspace advisory lock. Separate callers use
independent leases. Outer snapshots are repeatable read and PostgreSQL read only;
read scopes nested inside an existing transaction inherit that transaction's
snapshot and reject mutating SQL through the facade.

SQLite remains independent of PostgreSQL. Its async facade serializes connection
operations through the full awaited callback, uses explicit BEGIN/COMMIT and
savepoints, and preserves the native provider-operation flush at commit. Native
better-sqlite3 transaction callbacks must remain synchronous. Tests injecting a
native SQLite connection into async services must wrap it with `asyncSqlite`.

PostgreSQL backup exports its snapshot inside one awaited read transaction and
holds the lease through pg_dump, reference checks and the backend identity check.
Neither failed queries nor ambiguous transactions are replayed automatically.
Session Redis waits use asynchronous worker notifications and keep active work
referenced until its notification completes.

Verification commands (one test process at a time):

```sh
npm --prefix apps/server run typecheck
node --test --test-concurrency=1 apps/server/test/*.test.ts
node --test --test-concurrency=1 tools/release/*.test.ts
YOURWIKI_TEST_PRODUCT_POSTGRES_URL=... node apps/server/src/postgres/runtime.test.ts
YOURWIKI_TEST_PRODUCT_POSTGRES_URL=... node apps/server/test/database-async.test.ts
YOURWIKI_API_KEYS_POSTGRES_URL=... node tools/release/product-api-keys.test.ts
```

The schema test requires a fresh disposable database. API-key/timeline PostgreSQL
fixtures create and remove databases prefixed `wiki_async_`; their connection
must be an explicitly authorized disposable test server. Backup acceptance needs
two separate fresh databases and PostgreSQL tools on PATH. Optional Redis tests
require an isolated Redis database and install the Redis-only image in a temporary
directory; they never flush the server. Global Redis pause/outage checks run only when
`YOURWIKI_TEST_DEDICATED_REDIS=1` explicitly selects a dedicated server.

Repository SQL now selects explicit SQLite/PostgreSQL statements with
`repositorySql(db, sqlite, postgres)`. The pooled adapter only binds positional
`?` parameters; it never guesses aliases, column names, JSON types, scalar
functions, index hints, table introspection or generated IDs. Quote result aliases
in both dialects when their case matters. History imports explicitly request
`RETURNING rowid`. Schema migration generation remains a separate build step.

Ordinary PostgreSQL writers still take the exclusive workspace advisory lock.
`commitPreparedSave`, document rename, preview request/publication and direct-write
recovery opt into a shared workspace barrier and an exclusive
per-document lock, in that order. Two different documents can save concurrently;
one document's revision, history, delivery and preview changes remain one ordered
transaction. ACL, location, lifecycle, Office and other broad writers wait for
these saves and exclude new saves while they mutate shared state. Nested saves
inside Office/SaveJournal transactions retain the caller's broader lock. Nested
queue savepoints inherit the save's barrier rather than upgrading it. Hash
collisions only add serialization. SQLite remains a single writer. This is a
narrow concurrency improvement, not removal of all workspace serialization.

Group creation and rename use the shared workspace barrier and a separate exclusive
lock for the entire group-name uniqueness domain. Different groups racing for one
name still produce one successful operation and one conflict. Authorization and
live-group checks remain inside the transaction. Group membership, policy,
trash/purge and all other directory operations retain the exclusive workspace
barrier. The metadata path never changes membership or lifecycle state. Joining a different
scoped lock domain is rejected; callers needing several domains must start a
broad transaction. Same-document nested operations retain their existing scope.

A genuinely broad writer queued behind an active save intentionally blocks later
shared operations: PostgreSQL gives the waiting writer its turn. This preserves
ACL/lifecycle exclusion and prevents starvation. No polling, admission delay or
lock bypass is used. Narrowing frequent metadata, preview and recovery writers
removes their avoidable global queue; it does not promise independent writes can
pass a queued ACL change. Standalone queue enqueue/claim still use broad locks;
source-save queue savepoints inherit the document scope. Enabled history capture
can also contend on shared history counters.

Database row constraints can still introduce contention: for example, enabled
history capture allocates public history IDs through the shared history catalog
counter. The focused overlap proof uses ordinary default saves; it does not claim
that every history/provider configuration has zero shared-row waits.

Focused real-contention acceptance (disposable loopback PostgreSQL with CREATE
DATABASE permission; creates and drops its own database):

```sh
TEST_POSTGRES_SUITE_URL=... node apps/server/test/catalog-contention.test.ts
```

This test observes an actual queued exclusive advisory lock before admitting
later operations. It covers independent metadata/save overlap, same-document
ordering, group-name collisions, stale/current preview publication, committed
ACL revocation and unchanged source revisions after denial.
