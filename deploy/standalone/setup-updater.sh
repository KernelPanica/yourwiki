#!/bin/sh
# Provision the on-demand updater for a running, image-only product installation.
set -eu
if [ "${1:-}" = github ]; then
  if [ "$#" -lt 3 ] || [ "$#" -gt 4 ]; then
    echo "Usage: $0 github PRODUCT UPDATER_IMAGE [TOKEN_FILE]" >&2; exit 2
  fi
  product=$2; image=$3; token=${4:-}
  case "$product" in
    yourwiki) repo=https://github.com/KernelPanica/yourwiki ;;
    yourtask) repo=https://github.com/KernelPanica/YourTask ;;
    yourspace) repo=https://github.com/KernelPanica/YourSpace ;;
    yourdash) repo=https://github.com/KernelPanica/YourDash ;;
    *) echo 'PRODUCT must be yourwiki, yourtask, yourspace or yourdash.' >&2; exit 2 ;;
  esac
  [ -z "$token" ] || token=$(realpath "$token")
  cd "$(dirname "$0")"
  dir=$(pwd -P)
  services=$(docker compose --profile '*' config --services)
  has_service() { printf '%s\n' "$services" | grep -Fxq "$1"; }
  case "$product" in
    yourwiki) if has_service yourwiki; then primary=yourwiki; else primary=web; fi ;;
    *) primary=$product ;;
  esac
  has_service "$primary" || { echo "Missing product service: $primary" >&2; exit 1; }
  # Resolve all image consumers, including inactive setup/backup/worker services.
  # Read config on stdin inside the tools image; never print environment values.
  targets=$(docker compose --profile '*' config --format json | docker run --rm -i --network none --entrypoint node "$image" -e '
    let input = ""; process.stdin.on("data", c => input += c); process.stdin.on("end", () => {
      try {
        const services = JSON.parse(input).services, primary = process.argv[1];
        const image = services[primary]?.image;
        if (!image) throw Error();
        const names = [primary, ...Object.keys(services).filter(n => n !== primary && services[n].image === image)];
        if (names.some(n => !/^[a-zA-Z0-9][a-zA-Z0-9_-]*$/.test(n))) throw Error();
        process.stdout.write(names.join(" "));
      } catch { console.error("Cannot resolve product image consumers."); process.exitCode = 1; }
    });' "$primary")
  [ -n "$targets" ] || { echo 'Cannot resolve product image consumers.' >&2; exit 1; }
  container=$(docker compose ps -q "$primary")
  [ -n "$container" ] || { echo 'Start the product before configuring its updater.' >&2; exit 1; }
  installed=$(docker inspect -f '{{.Image}}' "$container")
  profile=$(docker image inspect -f '{{index .Config.Labels "io.ecosystem.build-profile"}}' "$installed")
  variant=$(docker image inspect -f '{{index .Config.Labels "net.yws.installation-variant"}}' "$installed")
  case "$profile" in ''|'<no value>') echo 'Installed image is missing io.ecosystem.build-profile; use a labelled release first.' >&2; exit 1 ;; esac
  case "$variant" in standalone|space-dependant|full-workspace) ;; *) echo 'Installed image is missing a supported net.yws.installation-variant label.' >&2; exit 1 ;; esac
  files=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.config_files"}}' "$container")
  project=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project"}}' "$container")
  workdir=$(docker inspect -f '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' "$container")
  [ "$workdir" = "$dir" ] || { echo 'Run setup from the installed kit owning this Compose project.' >&2; exit 1; }
  # Include previously enabled product updaters even before products are recreated.
  for extra in "$dir"/updater-*-compose.yaml "$dir"/updater-*-image.json; do
    [ ! -f "$extra" ] || files="$files,$extra"
  done
  service=updater
  count=0
  for main in yourspace yourtask yourdash yourwiki web; do
    if has_service "$main"; then count=$((count + 1)); fi
  done
  [ "$count" -le 1 ] || service="updater-$product"
  # No socket or network is needed for provisioning. The private token is only
  # inspected through a read-only mount; its contents never become arguments.
  set -- --rm -i --network none --user "$(id -u):$(id -g)" --mount "type=bind,src=$dir,dst=$dir" \
    --entrypoint node
  if [ -n "$token" ]; then
    case "$token" in *,*) echo 'Token path cannot contain a comma.' >&2; exit 1 ;; esac
    set -- "$@" --mount "type=bind,src=$token,dst=$token,readonly"
  fi
  docker run "$@" "$image" /usr/local/lib/product-updater/setup.mjs --github "$dir" "$repo" "$image" "$product" "$targets" "$profile" "$files" "$project" "$variant" "$service" ${token:+"$token"}
  exit
fi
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
  echo 'Expected a standalone YourTask, YourSpace or YourWiki Compose kit. Use github mode for GitHub Releases and YourDash.' >&2; exit 1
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
