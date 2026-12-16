#!/bin/sh
# Assemble a transferable kit from an already exported product image.
set -eu
if [ "$#" -ne 2 ]; then
  echo 'Usage: build-install-kit.sh IMAGE_TAR NEW_OUTPUT_DIRECTORY' >&2
  exit 2
fi
image=$1
output=$2
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
test -f "$image" || { echo 'Image archive not found' >&2; exit 1; }
mode=${YOURWIKI_AUTH_MODE:-external}
case "$mode" in
 external) ;;
 integrated)
  kit=${INTEGRATED_AUTH_KIT:?Set INTEGRATED_AUTH_KIT to a built integrated-auth kit}
  test -f "$kit/install.mjs" && test -f "$kit/consumer-install.sh" && test -f "$kit/consumer-install.mjs" && test -f "$kit/installer.id" && test -f "$kit/manifest.json" && test -f "$kit/image.tar" || { echo 'Incomplete integrated-auth kit' >&2; exit 1; }
  ;;
 *) echo 'YOURWIKI_AUTH_MODE must be external or integrated for kit selection' >&2; exit 2 ;;
esac
mkdir "$output"
cp "$here/compose.yaml" "$here/compose.storage.yaml" "$here/.env.example" "$here/runtime.env.example" "$here/admin.example.json" "$here/seccomp-sandbox.json" "$here/setup-updater.sh" "$here/README.md" "$here/storage-backends.md" "$output/"
cp "$image" "$output/yourwiki-image.tar"
if [ "$mode" = integrated ]; then
 mkdir "$output/integrated-auth"
  for file in install.mjs consumer-install.mjs consumer-install.sh installer.id image.tar manifest.json README.md; do
   test -f "$kit/$file" || { echo "Missing integrated-auth kit file: $file" >&2; exit 1; }
   cp "$kit/$file" "$output/integrated-auth/$file"
  done
 cp "$here/install-integrated.mjs" "$output/"
 cp "$kit/consumer-install.sh" "$output/install-integrated.sh"
fi
