#!/bin/sh
set -eu
providers=$(printf '%s' "${1:-local}" | tr -d ' ')
out=${2:?Output directory required}
mkdir -p "$out"
case ",$providers," in
 *,sftp,*|*,smb,*)
  mkdir -p "$out/yourwiki-network/licenses"
  CGO_ENABLED=0 go build -trimpath -ldflags='-s -w' -tags "$providers" -o "$out/yourwiki-network/transport" .
  go version -m "$out/yourwiki-network/transport" > "$out/yourwiki-network/BUILDINFO"
  go list -deps -tags "$providers" -f '{{if not .Standard}}{{.Module.Dir}}{{end}}' . | sort -u | while IFS= read -r dir; do
   [ -n "$dir" ] || continue
   name=$(printf '%s' "$dir" | tr '/@' '__')
   for file in "$dir"/LICENSE "$dir"/LICENSE.txt "$dir"/LICENSE.md "$dir"/COPYING; do
    [ ! -f "$file" ] || cp "$file" "$out/yourwiki-network/licenses/$name-$(basename "$file")"
   done
  done
 ;;
esac
