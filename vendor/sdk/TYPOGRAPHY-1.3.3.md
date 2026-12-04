# SDK 1.3.3 Cyrillic-only Raleway

Tokens 1.3.0 uses local normal and italic Raleway variable faces for U+0400–052F only. Existing IBM Latin and monospace fonts remain in use; preserve application IBM imports. UI 1.5.2 updates its tokens dependency; JavaScript API and non-font tokens remain compatible with SDK 1.3.1.

The full release is `yourworkspace-sdk-1.3.3.tar.gz`. Verify the seven package archives with `sha256sum -c SHA256SUMS-1.3.3`. Existing Markdown and storage pins remain unchanged.

Import `@yourworkspace/tokens/styles.css`. For SSR resolve `@yourworkspace/tokens/fonts/raleway-cyrillic.ttf` and `@yourworkspace/tokens/fonts/raleway-cyrillic-italic.ttf`; serve them under `fonts/` next to the tokens CSS URL with `font/ttf`. Include `dist/fonts/raleway-OFL.txt` when redistributing. Version CSS/font URLs together when caching.

The original TTF binaries are unmodified to preserve the Reserved Font Name under SIL OFL. Filenames describe CSS usage; original binary glyph sets remain complete.
