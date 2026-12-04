# Cache SDK 1.0.0

Archive SHA-256: `e2eb5f36b18f4d9b671e84e6e93cca1a5ba9d75890007e32af1c2d2bd38f7e03`.

The application uses the shared SDK public-cache lifecycle/secret helper and a build-selected integrated or Redis-compatible adapter. `tools/install-cache.mjs` physically removes the opposite adapter and rewrites package exports. Redis 6.4.0 client dependencies are locked separately in `tools/cache-redis` and installed only for Redis builds. See `docs/public-site-cache.md` in the product repository. No database or session behavior is changed.
