# Database and sessions: implementation status

SQLite and integrated sessions remain the defaults. The installed session backend
is selected while building an image with `--build-arg YWS_SESSION_TYPE=integrated`
or `redis`; runtime configuration cannot switch drivers. `installation-sessions.json`
and `net.yws.session-type` record the selection. Integrated builds remove the Redis
session adapter and worker. The Redis protocol client is included only when either
the catalog cache or sessions select Redis. Selecting Redis sessions alone does not
include the Redis catalog-cache adapter.

## Authoritative Redis sessions with SQL reference fences

Build the image with `YWS_SESSION_TYPE=redis`, then set the same
`YOURWIKI_SESSION_TYPE=redis` in `.env`, a connection URL in
`YOURWIKI_SESSION_URL`, and a stable, installation-specific
`YOURWIKI_SESSION_NAMESPACE` (1–128 ASCII letters, digits, underscores or hyphens).
Keep `.env` mode 0600. Redis supports both `redis://` and TLS `rediss://` URLs.
The cache and sessions have separate connection settings and namespaces; they may
use the same Redis server or different servers.

Alternatively set `YOURWIKI_SESSION_URL_FILE` and bind-mount that secret read-only
at the named path into **web, provider, conversion and maintenance** containers.
Configure exactly one URL source. No connection secret is included in image labels.

The Redis record and its TTL are required for every browser authentication and
Office capability authorization. A synchronous worker bridge preserves the existing
SQL transaction fences. Startup checks Redis with PING; an unreachable backend stops
startup. A runtime command failure rejects the operation, waits at most five seconds,
and never falls back to local authentication. After a timeout the next operation
starts a fresh worker and connection.

Redis owns the authenticating payload and the CSRF proof index. SQL retains only
identity/version/expiry references with a non-authenticating `!redis` marker in
place of the CSRF hash, for foreign keys, expiry indexes, audit and transactionally
ordered revocation. An integrated image rejects that marker; a Redis image rejects
old integrated rows. Backend changes therefore require a new login and cannot revive
sessions from the other backend. Removing a
SQL row or changing its account auth version immediately invalidates the session
across processes even if Redis still contains a record. Account revocation also
removes Redis records. A SQL transaction that rolls back after creating a Redis
record cannot authenticate through that orphaned record; Redis removes it at TTL.
Restoring a backup clears SQL session rows, so retained Redis records cannot revive
old sessions.

## Choose the primary database

For a source installation, set `YOURWIKI_DATABASE_TYPE=integrated` (SQLite) or
`postgres` in the Compose .env file before building. Select sessions independently
with `YOURWIKI_SESSION_TYPE=integrated` or `redis`. Integrated sessions use the
selected primary database. The same image runs web, conversion, provider and
offline maintenance. For an image-only installation select a matching image digest
in `YOURWIKI_IMAGE`. The installed database engine is recorded in
`/app/installation-database.json`.

A PostgreSQL installation needs an empty dedicated database in PostgreSQL 16
and a login with DDL permissions on its public schema. Set one of
`YOURWIKI_DATABASE_URL` and `YOURWIKI_DATABASE_URL_FILE`. Mount any secret
file at the same path in each service. PostgreSQL stores metadata. The workspace
volume still holds the encryption key, installation identity and binary files.

For a local database use the optional storage Compose file. In .env set
`YOURWIKI_POSTGRES_PASSWORD` to a generated secret and set
`YOURWIKI_DATABASE_URL` to `postgresql://yourwiki:<URL-encoded-password>@postgres:5432/yourwiki`.
From the repository root:

```sh
docker compose build web
docker compose -f compose.yaml -f deploy/standalone/compose.storage.yaml --profile postgres up -d --wait postgres
```

Continue with the normal installation and OIDC bootstrap. For Redis sessions,
also start the redis profile and configure the session URL and namespace described
above. For externally managed PostgreSQL supply its URL directly and omit the
local postgres service.

## Backup and recovery

Stop web, provider and conversion. Back up through the supplied maintenance
command and store the complete backup directory. PostgreSQL backups include a
database dump, referenced blobs and the workspace identity/key. On recovery use
the same database flavor, an empty database and a fresh workspace volume.
Verify the backup before restoring, then start the services. An existing SQLite
installation needs a separate data migration to change engines.

```sh
docker compose stop web provider conversion
docker compose run --rm maintenance backup /backups/checkpoint
docker compose run --rm maintenance verify-backup /backups/checkpoint
# On the independent target with its own empty volume and PostgreSQL DB:
docker compose run --rm maintenance restore /backups/checkpoint
docker compose up -d web provider conversion
```

## Verification

The cross-product acceptance runner is `engineering/tests/install/wiki-lifecycle.py`.
It takes the session type, current image, database type and previous matching image.
It creates temporary Compose projects and independent volumes, including an
independent PostgreSQL database on the restore side. Historical native-directory
tests in `tools/postgres` exercise an earlier repository slice. The installed
application uses the schema in `apps/server/src/postgres/product-schema.sql`.

### Maintenance and live backup

An administrator can enable maintenance in Wiki before starting a backup. Web and
worker containers and the backup command must share the same local workspace
volume with OS file locking. Coordination files are kept in
`/data/workspace.maintenance`, outside the backup. If a volume driver lacks
reliable cross-process filesystem locks, use a stopped, single-host installation
for backup.

The Compose backup process can share the running installation's release lock.
It first blocks new work and waits for admitted requests and workers to finish.
If the drain deadline expires the backup fails. Compose restarts workers and they
wait for maintenance to finish before accepting work. A separately enabled manual
pause survives the end of the backup. Restore, legacy import and purge continue
to require exclusive offline access. If the web container is stopped, serving
an HTML maintenance page requires the host's reverse proxy.

For host-admin recovery after a web admin session expires, use
`docker compose run --rm maintenance maintenance-status` and
`docker compose run --rm maintenance maintenance-off`. Clearing a manual
pause does not interrupt an active backup.
