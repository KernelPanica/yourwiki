# Public site-list cache

This cache holds only the validated public product/site listing used by the navigation switcher. It does not store accounts, database records or sessions. The upstream identity origin and this product's public origin are included in the cache scope, so a shared Redis-compatible service cannot accidentally mix installations. Cached envelopes are versioned, bounded and revalidated before use.

Select the provider while building:

```sh
docker build --build-arg YWS_CACHE_TYPE=integrated -t yourwiki:cache-integrated .
docker build --build-arg YWS_CACHE_TYPE=redis -t yourwiki:cache-redis .
```

`integrated` is the default in-process SDK cache. Its runtime image has no Redis client or Redis adapter entry point. `redis` selects the Redis protocol adapter, usable with a Redis-compatible Redis, Valkey or Dragonfly endpoint. The Redis image omits the integrated adapter entry point. The Redis client is installed from the separate locked `tools/cache-redis` dependency tree only for that build. `/app/installation-cache.json` and the image label `net.yws.cache-type` identify the fixed selection.

In source Compose, edit `x-yourworkspace.caching.type` (or its `YOURWIKI_CACHE_TYPE` environment expression) and rebuild. Image-only standalone Compose must select an image built with the intended provider. For an image-only Redis installation, set `YOURWIKI_IMAGE` to the supplied Redis image and `YOURWIKI_CACHE_TYPE=redis` in the Compose configuration. The type field validates the selected image; it does not install a missing adapter. Runtime `YWS_CACHE_TYPE` cannot change a built image; when ecosystem listings are enabled, an explicitly conflicting value is rejected rather than silently switching providers.

For a Redis build, configure exactly one runtime setting:

```sh
YWS_CACHE_URL=redis://cache:6379/0
# Or a mounted, read-only UTF-8 secret containing that URL:
YWS_CACHE_URL_FILE=/run/secrets/cache-url
```

Use `rediss://` for verified TLS. Credentials may be supplied in the URL; prefer the secret-file form so they are not embedded in deployment configuration or command lines. Mount the secret where the container user can read it. Both URL settings together, an unreadable secret or an invalid URL is a configuration error. Cache errors are sanitized; URLs and credentials are not included in cache-error responses or logs.

The shared SDK helper lazily opens the selected backend, bounds connection/command deadlines to 250 ms by default, and retries an initial connection failure after 30 seconds. The application fails open on cache operations: it still fetches the authoritative public listing or serves its last successful list. This does not instantiate a different cache provider.

Successful listings are fresh for 5 minutes. The backing entry is retained for up to 24 hours to provide a bounded stale record after a process restart. An already running service retains its last good local list during an upstream outage. Concurrent requests share one refresh. Wiki continues serving a stale successful list immediately while refreshing; Task retains its existing bounded refresh/fallback behavior. Standalone mode without an ecosystem listing does not contact a backing cache or another service.

Provider selection and cache availability never bypass the existing upstream validation, request timeouts or output ordering. Close hooks release only the cache resources owned by the application.
