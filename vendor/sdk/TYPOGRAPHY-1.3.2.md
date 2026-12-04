# SDK 1.3.2 local typography (historical, rolled back)

This release is preserved for history. Active consumer pins have been restored to SDK 1.3.1 (tokens 1.1.0, UI 1.5.0).

Release tokens 1.2.0 provides Space Grotesk (Latin) and Manrope (Cyrillic) through `@yourworkspace/tokens/styles.css`. Both WOFF2 assets and their OFL notices are local. UI 1.5.1 retains the existing JavaScript API and updates its tokens dependency. Colors, radii and monospace fonts retain their prior values.

See `yourworkspace-sdk-1.3.2.tar.gz` for the full release, installation guide and starter. Check the package archives with `sha256sum -c SHA256SUMS-1.3.2`. Consumer package manifests and lockfiles pin only the packages each application uses; existing Markdown and storage pins are preserved.

For SSR, resolve `@yourworkspace/tokens/fonts/space-grotesk.woff2` and `@yourworkspace/tokens/fonts/manrope.woff2`. Serve them under `fonts/` next to the tokens CSS URL, with `font/woff2`. Preserve `dist/fonts/space-grotesk-OFL.txt` and `dist/fonts/manrope-OFL.txt` when redistributing. Version font and CSS URLs together for immutable caches.
