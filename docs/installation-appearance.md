# Installed appearance

The SDK materializer selects one palette and color mode before the product is built. It removes its catalog/materializer and the unselected SDK palette/mode CSS. The product helper paints the original SVG/ICO artwork, reduces app-specific mode CSS, and writes `installation-appearance.json`. This selection is fixed for the resulting browser/server files.

Preferred source build:

```sh
docker build --build-arg YWS_PALETTE=blue --build-arg YWS_COLOR_MODE=dark -t yourwiki:local-blue-dark .
```

For a local installation without Docker, use a fresh disposable checkout/build directory with freshly installed dependencies (never an existing installation or the reusable developer checkout):

```sh
node tools/install-appearance.mjs --palette blue --color-mode dark
# Run the product's documented build/start commands in this same directory.
```

Wiki's separate web/server dependency roots are both materialized by the default `all` scope. Docker stages use `--scope web` and `--scope server` respectively. Unknown palette or color mode fails the build. Start from fresh dependencies to choose another profile. Default omitted settings are olive/adaptive.

A locked mode ignores stale browser and account preferences and omits the appearance selector. Adaptive installs retain the existing light/dark/system behavior. The root `data-yws-palette` and `data-yws-color-mode` attributes are emitted in the initial HTML; no palette script or CSP relaxation is needed. Runtime palette environment variables are deliberately not selectors.

Use the per-product Compose build arguments described in `.env.example`. For image-only standalone installation, choose the supplied palette-specific versioned image/tag or digest in the actual standalone Compose `.env`; there is no runtime palette registry or switch.
