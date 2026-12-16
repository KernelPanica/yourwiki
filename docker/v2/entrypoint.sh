#!/bin/sh
set -eu
umask 077
installed_database=$(node -p "JSON.parse(require('node:fs').readFileSync('/app/installation-database.json','utf8')).type")
requested_database=${YOURWIKI_DATABASE_TYPE:-$installed_database}
case "$requested_database" in sqlite) requested_database=integrated ;; esac
if [ "$requested_database" != "$installed_database" ]; then
 echo 'Database type differs from the installed image' >&2; exit 1
fi
export YOURWIKI_DATABASE_TYPE="$installed_database"
installed_sessions=$(node -p "JSON.parse(require('node:fs').readFileSync('/app/installation-sessions.json','utf8')).type")
requested_sessions=${YOURWIKI_SESSION_TYPE:-$installed_sessions}
case "$requested_sessions" in sqlite) requested_sessions=integrated ;; esac
if [ "$requested_sessions" != "$installed_sessions" ]; then
 echo 'Session type differs from the installed image' >&2; exit 1
fi
if [ "$installed_database" = integrated ] && [ -n "${YOURWIKI_DATABASE_URL:-}${YOURWIKI_DATABASE_URL_FILE:-}" ]; then
 echo 'This image uses integrated database; external database URLs are unsupported' >&2; exit 1
fi
if [ "$installed_sessions" = integrated ] && [ -n "${YOURWIKI_SESSION_URL:-}${YOURWIKI_SESSION_URL_FILE:-}" ]; then
 echo 'Integrated sessions do not accept Redis connection settings' >&2; exit 1
fi
root=${YOURWIKI_DATA:-/data}
worker_guard=/app/apps/server/src/maintenance-worker.ts
case "${1:-web}" in
 web)
  : "${YOURWIKI_PUBLIC_URL:?Set YOURWIKI_PUBLIC_URL to the public origin}"
  exec flock --shared --no-fork "$root/release.lock" npm --prefix /app/apps/server run start -- "$root/workspace/database.sqlite3" "$root/workspace/storage" "$root/workspace/encryption.key" "$YOURWIKI_PUBLIC_URL" /app/apps/web/dist --port 3100 --host 0.0.0.0;;
 rclone)
  exec flock --shared --no-fork "$root/release.lock" node --import "$worker_guard" /app/apps/server/src/rclone/manager-main.ts "$root/workspace" /opt/yourwiki-rclone-settings.json;;
 provider)
  exec flock --shared --no-fork "$root/release.lock" node --max-old-space-size=128 --import "$worker_guard" /app/apps/server/src/providers/worker-main.ts "$root/workspace/database.sqlite3" "$root/workspace/storage" "$root/workspace/encryption.key";;
 conversion)
  exec flock --shared --no-fork "$root/release.lock" node --max-old-space-size=384 --import "$worker_guard" /app/apps/server/src/worker/main.ts "$root/workspace/database.sqlite3" "$root/workspace/storage" --office-root /usr/lib/libreoffice;;
 maintenance-off|maintenance-status|setup|init-oidc|link-identity|backup|restore|restore-encrypted|migrate|purge-trash)
  command=$1; shift
  exec node /app/apps/server/src/release/cli.ts "$command" "$root" "$@";;
 verify-backup)
  shift; exec node /app/apps/server/src/release/cli.ts verify-backup "$@";;
 *) echo 'Unknown release command' >&2; exit 1;;
esac
