# Installation navigation and storage

`YOURWIKI_YOURSPACE_ISSUER` selects the trusted YourSpace product catalog. An absent catalog configuration shows YourWiki alone. External OIDC installations show YourWiki alone even if their issuer is configured. Product navigation does not grant resource access.

Set `YOURWIKI_PREVIOUS_TASK_ORIGIN` at server startup to the exact previous Task origin to enable old ticket return links. The current Task origin comes from the trusted catalog. `YOURWIKI_CURRENT_TASK_ORIGIN` remains supported as an explicit runtime override; a return is accepted only when that origin also matches the visible Task catalog entry. Origins must contain no credentials, path, query or fragment. HTTPS is required except for loopback development addresses. No previous origin is inferred from hostnames.

The existing build flags of the same names remain a compatibility fallback when runtime metadata is absent. New deployments can change these settings without rebuilding the web assets. Restart the Wiki server after changing environment settings.

The administrator Storage page lists all supported drivers and whether each is shipped in this build. `YOURWIKI_STORAGE_PROVIDERS` remains a build selection: enabling a driver omitted from the image requires installing a build containing that driver. Connections and resource permissions remain separate.
