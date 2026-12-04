# YourWiki API channels

The web process joins the existing Wiki Compose network and an independently
managed YourWorkspace internal network through `compose.internal.yaml`. Set
`YOURWORKSPACE_INTERNAL_NETWORK` to the name created by the deployment owner.
The overlay does not create that network. Only the `web` service joins it. The
existing published Wiki port, mounts, secrets, worker networks and URLs remain
in the normal deployment configuration.

Use the private service alias `yourwiki-internal` with port `3100` for
`/api/internal/integrations/documents/...`. Network membership provides
transport reachability. Wiki still validates delegated bearer tokens and ACLs
on each request. Do not publish this route through an ingress or other reverse
proxy. Configure YourTask to use the internal service alias for the internal Wiki
API. The application rejects public/external token types and cookies on this
internal API.

Include `nginx-http.conf` once in the `http {}` context. Include
`nginx-server.conf` in **every** externally reachable Wiki `server {}` block
alongside the existing Wiki proxy include, replacing the loopback upstream port
with the port already used by that installation. This adds explicit GET-only
allowlists for `/api/integrations/documents/resolve` and
`/api/integrations/documents/:id`. All other integration paths and the
normalized internal prefix return 404. Any percent-encoded public API path
is rejected before proxying. Encoding query parameter values remains
supported, including the `url` argument of `resolve`. This prevents
ambiguity between nginx's normalized location match and the raw URI it passes
upstream. It can affect callers that encode characters in API path segments;
supported document IDs use only letters, digits, `_` and `-`.

The external operations require an external YourSpace token with the
appropriate operation, audience, active superadmin owner and a successful
Wiki ACL check. The proxy does not make these decisions. It strips cookies on
external integration endpoints and does not log the request URI or token.
The server must reject internal delegated tokens at external routes and reject
ordinary browser cookies there. Keep the web backend bound to loopback for
host-facing traffic and protect it from any other public ingress that could
bypass these restrictions.

YourSpace's canonical HTTPS issuer and OIDC discovery URLs are unchanged. If
its canonical hostname resolves to an internal TLS relay on the shared
network, the relay must present a certificate trusted by Wiki and YourTask with a
SAN matching that canonical hostname. Configure the internal DNS alias only
on the relay and forward it to YourSpace. Do not disable TLS verification or
replace the issuer with a Docker hostname. When the deployed YourSpace
contract provides a separately configured internal introspection transport,
use that explicit internal address and continue checking the canonical
`iss` in every response.

Before starting services, validate the merged Compose and nginx configuration.
On an isolated environment, verify literal, percent-encoded and dot-segment
normalized internal paths are rejected at every public listener, including
requests carrying valid internal tokens or cookies. Verify the two allowed
public GET routes, denial of other methods, inaccessible external routes with
internal tokens, and a valid external token with current Wiki rights. Test the
internal path from YourTask with a delegated token and revocation. Check normal
Wiki/OIDC/OnlyOffice routes through their existing proxy locations. Preserve
the previous proxy and Compose files for rollback. D-10 holds production
release until the integrated checks are complete.

Include `nginx-space-server.conf` in every publicly reachable YourSpace
server block and include the shared `nginx-http.conf` once in its `http {}`
context. It denies both `/oauth/introspect` and
`/oauth/external-token/introspect`, their descendant paths and encoded OAuth
paths. These endpoints are reached over the internal network; their handlers
still authenticate the registered Wiki client. Internal transport may use the
explicit `YOURWIKI_YOURSPACE_INTERNAL_URL=http://yourspace:3200` while Wiki
continues comparing token `iss` with the canonical HTTPS issuer. Enable
`YOURWIKI_YOURSPACE_INTEGRATION_BEARER=1` and
`YOURWIKI_YOURSPACE_EXTERNAL_BEARER=1` only in the intended environment.

For an isolated nginx syntax and route check, mount this directory read-only at
`/etc/nginx/d11` and start nginx with `-c /etc/nginx/d11/nginx-test.conf`.
Expose fixture ports 8080 and 8081 on loopback only, then run
`./deploy/wiki-api-channels/check-proxy.sh http://127.0.0.1:8080 http://127.0.0.1:8081`.
The fixture upstream returns 200, so this check confirms routing and path
normalization only. Full authentication and ACL tests must use the real apps.
The test server uses HTTP because it is loopback-only. Public listeners must
terminate HTTPS with the normal validated certificate.

### Private HTTPS for the YourTask client

YourTask's server configuration currently validates a non-loopback Wiki API
address as HTTPS. Use a dedicated TLS relay on the shared Docker network
with [nginx-private.conf](nginx-private.conf), without a published port.
Replace its server name with the relay's network DNS alias and mount the
certificate and private key at the indicated paths. Configure YourTask to trust
the issuing CA, set `YOURTASK_YOURWIKI_API_URL=https://<private relay alias>`,
and keep `YOURTASK_YOURWIKI_URL` equal to the public Wiki URL used in links.
The relay exposes only the two private metadata reads. The public Wiki
gateway keeps its separate denial of the private namespace.

YourTask can keep its canonical Space HTTPS issuer using a trusted canonical
Space TLS endpoint routed through Docker DNS or split-horizon DNS. This
preserves issuer and endpoint validation while making the server traffic
stay on the private network. Keep the public Space gateway's introspection
denials in place.
