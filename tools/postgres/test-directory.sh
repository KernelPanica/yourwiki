#!/bin/sh
# Uses only a fresh disposable PostgreSQL container. No application database is selected.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
name="wiki-pg-directory-$$"
redis="$name-redis"
scratch=$(mktemp -d)
cleanup(){ docker rm -fv "$name" "$redis" >/dev/null 2>&1 || :; rm -rf "$scratch"; }
trap cleanup EXIT INT TERM
node "$here/migration-sql.mjs" > "$scratch/migrate.sql"
docker run -d --memory=256m --memory-swap=256m --cpus=1 --name "$name" -p 127.0.0.1::5432 -e POSTGRES_PASSWORD=temporary-test-only postgres:16 >/dev/null
attempt=0
until docker exec "$name" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; do
 attempt=$((attempt+1)); test "$attempt" -lt 60; sleep 1
done
docker exec "$name" createdb -U postgres test_migration_history
docker exec "$name" createdb -U postgres test_upgrade_history
migration_port=$(docker port "$name" 5432)
YOURWIKI_TEST_POSTGRES_URL="postgres://postgres:temporary-test-only@$migration_port/test_migration_history" YOURWIKI_TEST_UPGRADE_URL="postgres://postgres:temporary-test-only@$migration_port/test_upgrade_history" node --test "$here/migrations.test.mjs"
for iteration in first repeated; do docker exec -i "$name" psql -X -U postgres -d postgres < "$scratch/migrate.sql" > "$scratch/$iteration.log"; done
docker exec -i "$name" psql -X -U postgres -d postgres < "$here/directory-acceptance.sql" >/dev/null
binding=$(docker port "$name" 5432)
port=${binding##*:}
docker run -d --memory=96m --memory-swap=96m --cpus=0.5 --name "$redis" -p 127.0.0.1::6379 redis:7-alpine >/dev/null
for attempt in $(seq 1 50); do
 if docker exec "$redis" redis-cli ping 2>/dev/null | grep -q PONG; then break; fi
 sleep 1
done
export YOURWIKI_SESSION_URL="redis://$(docker port "$redis" 6379)"
export YOURWIKI_TEST_BLOB_ROOT="$scratch/blobs"
export YOURWIKI_SESSION_NAMESPACE="pg_acceptance"
YOURWIKI_TEST_POSTGRES_URL="postgres://postgres:temporary-test-only@127.0.0.1:$port/postgres" node --test --test-concurrency=1 "$here/publication.test.ts" "$here/document-metadata.test.ts" "$here/jobs.test.ts" "$here/sessions.test.ts" "$here/login-states.test.ts"
docker exec "$name" pg_dump -U postgres -d postgres --format=custom > "$scratch/backup.dump"
cp -a "$YOURWIKI_TEST_BLOB_ROOT" "$scratch/saved-blobs"
docker restart "$name" >/dev/null
attempt=0
until docker exec "$name" pg_isready -h 127.0.0.1 -U postgres >/dev/null 2>&1; do attempt=$((attempt+1)); test "$attempt" -lt 60; sleep 1; done
test "$(docker exec "$name" psql -X -At -U postgres -c "SELECT display_name FROM users WHERE id='member'")" = Updated
docker exec "$name" createdb -U postgres restored
docker exec -i "$name" pg_restore -U postgres -d restored --exit-on-error < "$scratch/backup.dump"
YOURWIKI_TEST_RESTORED=1 YOURWIKI_TEST_BLOB_ROOT="$scratch/saved-blobs" YOURWIKI_TEST_POSTGRES_URL="postgres://postgres:temporary-test-only@127.0.0.1:$(docker port "$name" 5432 | cut -d: -f2)/restored" node --test "$here/publication.test.ts"
for database in postgres restored; do
 test "$(docker exec "$name" psql -X -At -U postgres -d "$database" -c "SELECT display_name||':'||auth_version||':'||purged_at FROM users WHERE id='member'")" = Updated:2:1796428800000
 test "$(docker exec "$name" psql -X -At -U postgres -d "$database" -c 'SELECT count(*) FROM yourwiki_schema_migrations')" = 6
done
# A changed migration ledger must stop the runner before any schema/data mutation.
docker exec "$name" psql -X -U postgres -c "UPDATE yourwiki_schema_migrations SET checksum='tampered'" >/dev/null
if docker exec -i "$name" psql -X -U postgres < "$scratch/migrate.sql" > "$scratch/rejected.log" 2>&1; then echo 'Checksum mismatch accepted' >&2; exit 1; fi
printf '%s\n' 'PostgreSQL directory/metadata migrations, concurrency, restart and pg_dump restore passed.'
