# Release variants

Every image runs yourwiki only. Standalone and space-dependant use the integrated database and sessions. Full-workspace uses PostgreSQL and Redis, with local and Google Drive storage and the rclone transport. Configure the corresponding database URL and Redis session URL using this product's deployment guide. Separate databases, credentials and Redis key spaces are required for each product.

- standalone supports external OIDC or the separate integrated-auth kit.
- space-dependant configures the product for YourSpace identity.
- full-workspace configures the product for YourSpace identity and includes the integration manifest. Configure the URLs, credentials, permissions, and optional adapters required by the other services.

YourSpace is itself the identity provider. Its three presets describe the intended surrounding deployment.

Each image includes its contract at /opt/yourworkspace/release-variant.json and an OCI variant label. Review this contract before deployment. For the existing product compose file, apply the matching overlay and set YWS_IMAGE_REF to the immutable image digest, then run Docker Compose with --no-build. Preserve the existing environment, volumes, secrets and database. Do not expect any variant to start other products inside its own container.

GitHub Actions publishes one immutable tag per commit and variant, plus a moving variant tag. The GitHub release includes an image digest manifest and these Compose overlays. The pipeline publishes artifacts only, and the installation updater still requires review and confirmation before updating a server.

Full-workspace installation requires the published full-workspace image digest for each product, the existing product Compose files, PostgreSQL and Redis, HTTPS public URLs for all services, and independently generated OIDC client credentials registered in YourSpace. Configure each product using its supplied environment and secrets examples, establish connectivity between its containers and the shared databases, and apply the matching overlay after the base Compose file. Wiki also requires the existing rclone setup and its product-specific volumes. YourDash requires its separately installed YourTask adapter and delegation key before enabling that integration. The image does not create, migrate or delete shared databases on its own. Back up and verify existing installations before changing their image.
