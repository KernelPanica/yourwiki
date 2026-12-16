#!/bin/sh
# Provision the on-demand updater for a running, image-only product installation.
set -eu
if [ "$#" -ne 4 ]; then
  echo "Usage: $0 RELEASE_REPOSITORY SIGNING_FINGERPRINT PUBLIC_KEY_FILE UPDATER_IMAGE" >&2
  exit 2
fi
repo=$1
fingerprint=$2
key=$(realpath "$3")
image=$4
test -f "$key"
cd "$(dirname "$0")"
dir=$(pwd -P)
services=$(docker compose --profile '*' config --services)
has_service() { printf '%s\n' "$services" | grep -Fxq "$1"; }
if has_service yourtask; then
  product=yourtask; targets=yourtask
elif has_service yourspace && has_service backup; then
  product=yourspace; targets='yourspace backup'
elif has_service web && has_service provider && has_service conversion && has_service maintenance; then
  product=yourwiki; targets='web provider conversion maintenance'
else
  echo 'Expected a standalone YourTask, YourSpace or YourWiki Compose kit.' >&2; exit 1
fi
has_service updater
container=$(docker compose ps -q "${targets%% *}")
[ -n "$container" ] || { echo 'Start the product before configuring its updater.' >&2; exit 1; }
installed=$(docker inspect -f '{{.Image}}' "$container")
profile=$(docker image inspect -f '{{index .Config.Labels "io.ecosystem.build-profile"}}' "$installed")
version=$(docker image inspect -f '{{index .Config.Labels "org.opencontainers.image.version"}}' "$installed")
printf '%s\n' "$version" | grep -Eq '^v(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$' || {
  echo 'The installed image must carry org.opencontainers.image.version=vMAJOR.MINOR.PATCH.' >&2; exit 1
}
files=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$container")
project=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$container")
workdir=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$container")
[ "$workdir" = "$dir" ] || { echo 'Run setup from the installed kit owning this Compose project.' >&2; exit 1; }

# Use the tools in the updater image. Provisioning does not need the Docker socket inside this container.
docker run --rm -i --network none --user "$(id -u):$(id -g)" -v "$dir:$dir" -v "$key:/input-key:ro" \
  --entrypoint node "$image" /usr/local/lib/product-updater/setup.mjs "$dir" "$repo" "$fingerprint" "$image" "$product" "$targets" "$profile" "$files" "$project"
