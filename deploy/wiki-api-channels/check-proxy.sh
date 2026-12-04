#!/bin/sh
# Against isolated test listeners only. Does not submit credentials or write data.
set -eu
wiki=${1:?Pass the isolated Wiki proxy origin}
space=${2:?Pass the isolated Space proxy origin}
probe() {
  expected=$1
  method=$2
  url=$3
  status=$(curl --path-as-is --silent --show-error --max-time 5 -o /dev/null -w '%{http_code}' -X "$method" "$url")
  if [ "$status" != "$expected" ]; then
    printf 'FAIL %s %s expected=%s actual=%s\n' "$method" "$url" "$expected" "$status" >&2
    exit 1
  fi
  printf 'PASS %s %s %s\n' "$method" "$url" "$status"
}
probe 200 GET "$wiki/api/integrations/documents/resolve?url=https%3A%2F%2Fexample.test%2Fa"
probe 200 GET "$wiki/api/integrations/documents/abcdef-123"
probe 405 POST "$wiki/api/integrations/documents/abcdef-123"
probe 404 GET "$wiki/api/integrations/documents/id/extra"
probe 404 GET "$wiki/api/internal/integrations/documents/abcdef-123"
probe 404 GET "$wiki/api%2Finternal/integrations/documents/abcdef-123"
probe 404 GET "$wiki/%61pi/internal/integrations/documents/abcdef-123"
probe 404 GET "$wiki/api/%2569nternal/integrations/documents/abcdef-123"
probe 404 GET "$wiki/api/foo/../internal/integrations/documents/abcdef-123"
probe 404 GET "$space/oauth/introspect"
probe 404 GET "$space/oauth/external-token/introspect"
probe 404 GET "$space/oauth/%69ntrospect"
probe 404 GET "$space/oauth/foo/../introspect"
probe 200 GET "$space/oauth/authorize"
