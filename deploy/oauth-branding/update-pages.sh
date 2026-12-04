#!/bin/sh
# Run on the nginx host after updating the policy sources from Git.
set -eu

source_dir=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
target_dir=/var/www/yourwiki-legal

for page in terms privacy; do
    if [ ! -s "$source_dir/$page.html" ]; then
        printf 'Missing or empty policy page: %s\n' "$page.html" >&2
        exit 1
    fi
done

install -d -m 0755 "$target_dir"
stage=$(mktemp -d "$target_dir/.update.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
trap 'exit 1' HUP INT TERM

for page in terms privacy; do
    install -m 0644 "$source_dir/$page.html" "$stage/$page.html"
done
for page in terms privacy; do
    mv -fT -- "$stage/$page.html" "$target_dir/$page.html"
done
