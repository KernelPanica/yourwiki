#!/bin/sh
set -eu
version=v1.76.0
go mod download "github.com/rclone/rclone@$version"
source_dir="$(go env GOMODCACHE)/github.com/rclone/rclone@$version"
work=${1:-/build/wiki-drive}
output=${2:-/out}
entry=${3:-/build/wiki-main.go}
mkdir -p "$work" "$output"
# Build inside the upstream module to use its pinned dependencies and replace directives.
cp -R "$source_dir/." "$work/"
chmod u+w "$work/rclone.go"
cp "$entry" "$work/rclone.go"
cd "$work"
# lsjson otherwise imports and registers the crypt transport for --encrypted.
chmod u+w fs/operations fs/operations/lsjson.go docs/data/backends
patch -p1 < "$(dirname "$entry")/drive-only.patch"
find docs/data/backends -name '*.yaml' ! -name drive.yaml ! -name local.yaml -delete
export CGO_ENABLED=0 GOFLAGS=-buildvcs=false
registered=$(go list -deps . | sed -n 's|^github.com/rclone/rclone/backend/\([^/]*\)$|\1|p' | sed '/^overview$/d' | sort -u)
[ "$registered" = "$(printf 'drive\nlocal')" ] || { echo "Unexpected compiled rclone backends: $registered" >&2; exit 1; }
go build -trimpath -ldflags "-s -w -X github.com/rclone/rclone/fs.Version=$version" -o "$output/rclone" .
cp COPYING "$output/rclone-LICENSE"
