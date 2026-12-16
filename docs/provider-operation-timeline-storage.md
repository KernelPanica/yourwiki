# Provider operation timeline storage

Delivery, sync and sync-action status changes are stored per document in `provider_operation_events`. Each event has a decimal-string cursor, its own server timestamp, a kind and a public status projection. Equal timestamps remain separate events. The journal stores no document content, provider credentials or session data.

Capture runs without a browser subscription. SQLite's installed database adapter flushes affected documents before the outer transaction commits; PostgreSQL uses deferred constraint triggers. Both capture the final transaction projection, avoiding intermediate statuses from multi-row operations. Identical projections and lease heartbeat writes do not add events. All web and worker SQLite database connections must use the installed adapter.

Expired leases have persisted deadlines. A later write or timeline read materializes the expired status at the original deadline before capturing subsequent changes. Thus a period without readers does not lose a lease-expiry transition. PostgreSQL writers and timeline readers share a per-document transaction advisory lock, preventing a cursor from passing an event whose transaction has not committed yet.

The journal has no short retention window. Completed resource purge removes journal metadata and prevents further capture for the tombstoned document; physical document deletion cascades cleanup. Timeline routes independently enforce current document access and session-bound signed cursors.

SQLite migration 82 installs the journal. PostgreSQL native migration 2 installs the equivalent tables, views and triggers. Native migration 1 remains byte-identical to the historical first 81 SQLite migrations. The generator accepts `--output-dir` for reproducibility checks without overwriting checked-in artifacts.

Verification covers real delivery and action writes, same-time pagination, offline lease expiry, rollback, final-only multi-row confirmation, purge, native upgrade, and concurrent PostgreSQL readers/writers. Release checks used SQLite and a disposable PostgreSQL 16 instance; production load and live provider traffic were not exercised.
