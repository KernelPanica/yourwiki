# Reference palette

SDK 1.4.0 uses ink `#11120D`, olive `#565449`, sand `#D8CFBC` and cream `#FFFBF4`. Import `@yourworkspace/tokens/styles.css` before UI styles. Use `data-yws-theme="light"` or `data-yws-theme="dark"` for a subtree, or root `data-theme="dark"`. Root `data-theme="auto"` follows `prefers-color-scheme: dark` before hydration.

| Role | Light | Dark |
| --- | --- | --- |
| Canvas / text | cream / ink | ink / cream |
| Primary / on-primary | olive / cream | sand / ink |
| Secondary text | olive | sand |
| Raised surface | cream | #1D1E18 |
| Subtle surface | sand | #26271F |
| Hover surface | #ECE5D7 | #313129 |
| Border / strong border | sand / olive | olive / #9D9685 |
| Focus | olive | sand |

Success, warning and danger retain their existing semantic colors. Raleway remains restricted to Cyrillic U+0400–052F; retain IBM Latin and monospace font imports. Component structure, icons, logo geometry and animations are unchanged.

## Recoloring existing logo artwork

Fixed palette slots: `--yws-brand-ink`, `--yws-brand-olive`, `--yws-brand-sand`, `--yws-brand-cream`. Existing filled-square artwork uses `var(--yws-brand-olive, #565449)` for its background and `var(--yws-brand-cream, #FFFBF4)` for its foreground in both themes. This pair retains text/icon contrast.

For existing unboxed glyphs, `--yws-brand-mark` resolves to olive in light mode and sand in dark mode. `--yws-brand-surface` resolves to cream in light mode and ink in dark mode. An inline SVG can use `currentColor` or these custom properties while retaining every path and animation. An external SVG does not inherit page CSS properties, so retain explicit palette fallbacks in the existing artwork. The SDK contains no shared logo geometry and introduces no new mark.

Use the Palette story to inspect both themes with shared controls. Font serving/cache instructions remain in INSTALL.md.
