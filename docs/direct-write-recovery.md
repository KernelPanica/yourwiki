# Direct file write recovery

Direct `DocumentService.create/save` requests persist an operation intent in an
opaque private upload namespace before accepting bytes. The intent records the
author, intended document, expected revision and stable recovery ID. Its atomic
rename, file fsync and directory fsync complete before the stream is consumed.
Complete content is fsynced in that namespace, verified and adopted into the main
immutable store before the database transaction starts. A confirmed commit allows
removal of only that operation's namespace; cleanup failure preserves success.

Configured startup reconciles these namespaces before opening the app. A tiny
per-namespace coordination file reuses the existing `node:sqlite` OS-lock pattern
from maintenance coordination; it stores no business data and requires no new
package or database service. The request holds the claim across receipt and commit.
Reconciliation takes a nonblocking claim and skips an operation still owned by
another process. The kernel releases the claim on process exit. This never pauses
sibling web requests or adds a global maintenance window. It verifies
complete blobs, adopts them, and checks the exact document revision and digest.
Already committed content creates no extra recovery copy. Uncommitted content is
registered in `recovery_copies` with the stable intent ID. The stored document,
digest and size must match before the namespace is marked resolved. A crash
between the database commit and that marker is safe to retry. Recovery never
replays the original mutation or permissions.
If both commit and recovery database access fail, the response still carries the
stable recovery ID and the durable namespace survives for the next startup.
A database or validation failure during startup stops startup and leaves the
namespace intact. No unresolved namespace or ambiguous original is deleted.

Office ingress, resumable uploads and SaveJournal continue using their existing
journals. Reconciliation skips namespaces without a direct-write intent. Prepared
commit APIs remain internal and require their caller to own durable payloads and
its existing recovery contract.

Limitations: a namespace with no complete immutable blob may contain interrupted
staging data; it is retained for operator inspection, never promoted as a complete
request. A process stopping before the intent rename cannot have consumed any
request bytes. Recovered and ambiguous namespaces remain on disk for review.
Operators must monitor disk use and review retention. After successful recovery
the marker is atomically renamed to `direct-resolved.json`. Further restarts
skip these payloads. More than one completed payload under one operation ID
requires manual review. Direct adoption verifies the bytes. An unavailable or
corrupt storage device cannot provide recovery guarantees beyond its successful
fsync acknowledgments. These checks cover local synthetic files and both database
engines. They do not simulate a live provider or hardware power loss.

Focused regression: `node --test --test-concurrency=1
apps/server/test/direct-write-intents.test.ts`. Run with the configured synthetic
PostgreSQL environment for that engine. The test kills a separate Node process
after durable bytes, checks live cross-process claims are skipped, injects commit plus recovery DB failures, verifies restart
idempotency and committed detection, rejects corrupt content without deleting it,
and checks unrelated-save overlap, same-document exclusion and the catalog barrier.
The local coordination file relies on the same OS filesystem locks as existing
maintenance coordination. Keep its release handle reachable until the request's
`finally` block; dropping that handle can allow garbage collection to close it.
