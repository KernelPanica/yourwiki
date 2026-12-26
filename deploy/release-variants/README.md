# Release variants

Every image runs yourwiki only. Standalone and space-dependant use the integrated database and sessions. Full-workspace uses PostgreSQL and Redis, with local and Google Drive storage and the rclone transport. Configure the corresponding database URL and Redis session URL using this product's deployment guide. Separate databases, credentials and Redis key spaces are required for each product.

- standalone supports external OIDC or the separate integrated-auth kit.
- space-dependant configures the product for YourSpace identity.
- full-workspace configures the product for YourSpace identity and includes the integration manifest. Configure the URLs, credentials, permissions, and optional adapters required by the other services.

YourSpace is itself the identity provider. Its three presets describe the intended surrounding deployment.

Each image includes its contract at /opt/yourworkspace/release-variant.json and an OCI variant label. Review this contract before deployment. For the existing product compose file, apply the matching overlay and set YWS_IMAGE_REF to the immutable image digest, then run Docker Compose with --no-build. Preserve the existing environment, volumes, secrets and database. Do not expect any variant to start other products inside its own container.

GitHub Actions publishes one immutable tag per commit and variant, plus a moving variant tag. The GitHub release includes an image digest manifest and these Compose overlays. The pipeline publishes artifacts only, and the installation updater still requires review and confirmation before updating a server.

For a fresh ecosystem, download full-workspace.compose.yaml, full-workspace.env.example and INSTALL.md from the same GitHub release. The product in this release is pinned by digest. Set explicit digests for the other three products before deploying. Follow INSTALL.md for database initialization, keys, YourSpace registration and HTTPS. The file full-workspace.product.compose.yaml is the single-product overlay for an existing installation. Preserve your volumes, credentials, storage drivers and backups on upgrades.

## Standalone sign-in choice

The operator chooses the identity provider at installation. The existing runtime.env file is the source for credentials; the standalone overlay exposes YOURWIKI_AUTH_MODE for selection. Set YOURWIKI_AUTH_MODE to oidc for external OIDC and configure YOURWIKI_OIDC_ISSUER, YOURWIKI_OIDC_CLIENT_ID and YOURWIKI_OIDC_CLIENT_SECRET_FILE. To connect YourSpace, set YOURWIKI_AUTH_MODE to yourspace and configure YOURWIKI_YOURSPACE_ISSUER, YOURWIKI_YOURSPACE_CLIENT_ID and YOURWIKI_YOURSPACE_CLIENT_SECRET_FILE. For the separate integrated identity service, keep YOURWIKI_AUTH_MODE=oidc and point the external OIDC settings to its HTTPS issuer.

The integrated identity service is a separate optional sidecar. Build or obtain the integrated-auth installation kit described in the product standalone installation guide and run its installer for a new installation. It creates its own identity database, registers the product callback and writes the issuer and client settings. Selecting an issuer does not start the sidecar or transfer accounts from another provider. Preserve existing identity data on upgrades.

Merge deploy/standalone/compose.yaml with deploy/release-variants/standalone.compose.yaml, set YWS_IMAGE_REF to the immutable standalone image digest and pass --no-build. Load both the main .env and runtime.env with --env-file .env --env-file runtime.env so YOURWIKI_AUTH_MODE in runtime.env is used for Compose interpolation. Review the expanded configuration with docker compose config before starting the service. Secrets belong in the established environment or mounted secret files, not in this overlay.

## Release permissions

The default branch builds all three variants with read-only repository access. A separate runner downloads the exact artifact ID from that build and checks the bundle and Docker image IDs before registry login. SHA-256 detects changes during transfer. It does not independently attest to the build source.

Configure the GitHub environment `production-release` to restrict publication to the default branch. For manual approval, add required reviewers and prevent self-review in repository settings. Referencing the environment in YAML alone does not require approval. Without a reviewer rule the automatic release continues after a successful build. If the artifact has expired after seven days, rerun the complete workflow.
