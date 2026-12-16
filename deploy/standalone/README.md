# YourWiki standalone installation

This kit installs YourWiki from one prebuilt image, independently of YourSpace, YourTask and YourDash. Copy this directory to an empty deployment directory. The runtime needs Docker Compose v2 and an existing HTTPS reverse proxy. It mounts no application checkout. The named `workspace` volume stores originals, the encryption key and, for integrated installations, the SQLite database. PostgreSQL installations keep metadata in their dedicated database. Local document storage works without Google, rclone, or an office server. Configure optional providers separately; this kit does not enable them.

## Load a delivered image bundle

The standalone release includes `yourwiki-standalone-2026.12.02.tar.gz` and `SHA256SUMS`. Verify and load before configuration:

```sh
sha256sum -c SHA256SUMS
docker load -i yourwiki-standalone-2026.12.02.tar.gz
```

The image tag is `yourwiki:standalone-2026.12.02`. No source checkout is required to run it. The source-repository kit contains the configuration files only; build/export the image below when not using a delivered release bundle.

## Build and configure

From the reviewed YourWiki checkout, build once (network access is required):

```sh
docker build -t yourwiki:standalone-2026.12.02 .
```

For PostgreSQL, build the selected database and session drivers into a separate image:

```sh
docker build --build-arg YWS_DATABASE_TYPE=postgres --build-arg YWS_SESSION_TYPE=integrated -t yourwiki:postgres-integrated .
```

Set `YOURWIKI_IMAGE` to that image and `YOURWIKI_DATABASE_TYPE=postgres` in the kit's .env. Set the database URL or mount its secret. For Redis sessions select `redis` at build time and set the matching runtime session configuration. [Database, sessions and recovery](storage-backends.md)

For another machine, push to your registry or use `docker save` / `docker load`. Use an immutable version or digest in production. In the copied kit:

```sh
cp .env.example .env
cp runtime.env.example runtime.env
mkdir -p config secrets backups
cp admin.example.json config/admin.json
chmod 700 config secrets backups
```

Edit `.env`, `runtime.env`, and `config/admin.json`. Store the OIDC client secret in `secrets/oidc-client`; make it readable by container UID 10001, with mode 0600. The backups directory must be writable by UID 10001 too. On Linux, an administrator can use `chown 10001:10001 secrets/oidc-client backups`. Do not commit deployment secrets.

Register a confidential Authorization Code client, `client_secret_basic`, RS256 ID tokens, PKCE S256, scopes `openid profile email`, and exact callback `https://wiki.example.org/api/auth/yourspace/callback`. The route name is retained for compatibility. Issuer may include a realm/path; copy its exact canonical value without a trailing slash. Discovery uses the issuer URL; discovered endpoints must use HTTPS (or the same loopback HTTP origin for local testing). Userinfo is required. Callback `iss` is optional, but validated when supplied. Opaque/JWT access tokens and normal variable-length codes are supported. External logout ends the local session; use your IdP to end its SSO session. Administrators must receive `amr` containing `mfa` in the signed ID token; configure MFA at the provider before bootstrapping.

Alternatively use `YOURWIKI_AUTH_MODE=yourspace` and the documented YourSpace variables in `runtime.env.example`. Keep its issuer and admin subject in `config/admin.json`. This preserves existing YourSpace login, profile and ecosystem navigation behavior. External mode performs no Space product/directory lookups and ignores Space-specific identity claims. Do not configure Space bearer integrations or private origin in external mode.

## Initialize and start

Obtain the administrator's stable `sub` directly from the trusted IdP administration console. The first visitor is never promoted. `init-oidc` creates exactly the explicitly configured administrator and binds its issuer/subject atomically; it refuses existing data.

```sh
docker compose run --rm maintenance init-oidc /config/admin.json
docker compose up -d web provider conversion
docker compose ps
curl --fail http://127.0.0.1:3100/ready/
```

Route HTTPS to the loopback web port with WebSocket support. Log in using the configured MFA account. No local password exists. Other first-time identities become ordinary members; document ACLs and roles remain local.

## Link existing accounts / recover administrator access

Stop all writers first (`docker compose down`, without `-v`), then make a backup as below. Prepare `config/link.json` containing `{"issuer":"https://id.example.org/realms/team","subject":"trusted-sub","userId":"existing-wiki-user-id"}`. Obtain the local ID from your account inventory or an offline database copy. Verify the target person outside YourWiki. Never use email/username matching.

```sh
docker compose run --rm maintenance link-identity /config/link.json
docker compose up -d web provider conversion
```

The command keeps the existing local user ID, admin role, memberships, ownership and ACLs; it revokes that user's sessions and audits the link. Conflicting existing identities are rejected, never reassigned. One user can have one subject per issuer. To change a subject on the same issuer, do not delete/recreate the user: recover the original stable subject at the IdP, or use a reviewed offline migration. For an issuer change, explicitly link each existing account before starting the new configuration. Changing only issuer values creates unrelated member accounts and does not migrate permissions. Account/password/MFA reset is performed at the IdP; YourWiki does not reset IdP credentials.

## Backup, restore, reset, upgrade

Stop all runtime services before maintenance; the release lock also prevents concurrent writers.

```sh
docker compose down
docker compose run --rm maintenance backup /backups/snapshot-2026-12-02
docker compose run --rm maintenance verify-backup /backups/snapshot-2026-12-02
docker compose up -d web provider conversion
```

Backups contain the encryption key and sensitive content: store encrypted off-machine copies with restricted access. For recovery, use a **new project name** (`YOURWIKI_PROJECT=yourwiki-recovery` in `.env`) so its data volume is empty, then:

```sh
docker compose run --rm maintenance restore /backups/snapshot-2026-12-02
docker compose up -d web provider conversion
```

Restore verifies checksums, refuses existing data, revokes sessions and disables provider connections for review. Keep the old volume until recovery has been checked. To reset a disposable test install, choose another project name and initialize fresh; no reset command deletes existing volumes. This also makes failed-install recovery explicit.

For upgrades, stop services and take/verify a backup first. Set `YOURWIKI_IMAGE` to the new reviewed image/digest, `docker compose pull` if using a registry, then `docker compose up -d web provider conversion`. The server applies versioned schema migrations. Verify readiness, MFA login, an existing restricted document, edit/save, and backup before discarding the old image. Do not downgrade against a migrated database; restore the pre-upgrade backup into a new volume with the previous image.

The kit includes the repository's seccomp sandbox profile and applies the same web/conversion security options as the main compose, including its AppArmor setting. Conversion runs under the image's existing bubblewrap sandbox. Hosts must support unprivileged user namespaces / bubblewrap; validate an actual office conversion on the target host before enabling imports. Optional Collabora/OnlyOffice, Google credentials and rclone mounts require their own configuration and are outside this minimal kit.

## Installation appearance

Each image contains one palette and one color-mode profile. The default source build is `olive` + `adaptive`. Available build choices are `blue`, `olive`, `orange`, `purple` and `light`, `dark`, `adaptive`. A locked `light` or `dark` image has no theme selector and ignores saved browser mode preferences. Icons, fonts, animations and semantic status colors are preserved.

For a custom image, build from the reviewed checkout:

```sh
docker build --build-arg YWS_PALETTE=orange --build-arg YWS_COLOR_MODE=dark -t yourwiki:VERSION-orange-dark .
```

In this image-only kit, set `YOURWIKI_IMAGE=yourwiki:VERSION-orange-dark` to that supplied image/tag or digest. Changing runtime `YWS_PALETTE` or `YWS_COLOR_MODE` does not change an existing image. Build/load another image to change the installation appearance; no source checkout is required on the installation host. Existing delivered release tags keep their original appearance.

For source Compose builds, set `YOURWIKI_PALETTE` and `YOURWIKI_COLOR_MODE` in the build environment/`.env` (generic `YWS_PALETTE` and `YWS_COLOR_MODE` are fallbacks), then rebuild. Inspect `/app/installation-appearance.json` inside the resulting image to confirm its single installed profile.

### Storage included in the image

Select storage before building. For a dark, orange Google Drive installation using the API:

```sh
docker build --build-arg YWS_PALETTE=orange --build-arg YWS_COLOR_MODE=dark \
  --build-arg YOURWIKI_STORAGE_PROVIDERS=google --build-arg YOURWIKI_DRIVE_TRANSPORT=api \
  -t yourwiki:orange-dark-google .
```

Set `YOURWIKI_IMAGE=yourwiki:orange-dark-google` after loading this image. Read `/app/apps/server/src/storage-installation.json` in the image to confirm its installed drivers. Select from `local,google,onedrive,github,smb,sftp`. SQLite and internal blob storage are common to every build. Before replacing an existing image, build with all active connections and validate a backup separately. For existing Drive mounts, also select the rclone transport and use the Linux FUSE deployment overlay.

Verify staged profiles with `node tools/release/test-storage-profiles.mjs` from the source checkout after installing server dependencies. For a built network profile, run `sh tools/release/test-network-install.sh IMAGE` to exercise file IO against disposable SMB/SFTP servers. The script cleans up its own containers and network.

Use `sh tools/release/check-storage-image.sh IMAGE` to compare the frontend manifest and installed server drivers in a container without network access.

## Optional on-demand updater

From the running installation directory, run the included setup helper once. Supply the release repository, the independently verified OpenPGP fingerprint and public key file, and the trusted updater image. The updater image may be loaded locally or supplied by registry digest.

```sh
./setup-updater.sh https://github.com/KernelPanica/yourwiki.git "$RELEASE_FINGERPRINT" ./release.asc "$UPDATER_IMAGE"
docker compose run --rm updater check
docker compose run --rm updater update
```

Setup reads the deployed image profile and Compose project. It writes the signing configuration and adds a managed section to the installation’s existing `.env`. Run Compose from this directory so it loads the recorded file list, including `updater-image.json`. The update command displays the cumulative changes, requests confirmation, then recreates the active product services. Keep the installation configuration and data when replacing a kit.

The image archive supplied to `build-install-kit.sh` must come from a release candidate carrying both its exact `io.ecosystem.build-profile` and stable `org.opencontainers.image.version` (`vMAJOR.MINOR.PATCH`) labels. The kit assembler copies the supplied image archive without rewriting its labels.

### Manual configuration for existing deployments

The `updater` Compose profile is off by default. A trusted host administrator may opt in after configuring the shared YourWorkspace updater, its signed release repository and trusted signing keyring. It mounts the Docker socket and the complete installation directory: this grants host-level Docker control and access to installation secrets. Never expose it to untrusted users or run it as a background service. Back up the installation before updating.

The updater supports the image-only installation in this directory, targeting web, provider, conversion and maintenance. It requires a matching `io.ecosystem.build-profile` label on both installed and target images and rejects unsupported profiles, settings or migrations. Existing unlabelled images require a separately reviewed manual migration to a labelled release first. Follow the shared SDK updater instructions to create `updater.json` with absolute host paths and a private, pre-provisioned GPG trust directory. Set `compose_files` to the absolute path of `compose.yaml` followed by an absolute path for `compose.override.yaml`; set `project_directory` to the absolute installation directory, and `override_file` to that same override path. Include every target service listed above. Do not copy example configuration over existing secrets or settings.

Example `updater.json` (replace all placeholder values, including the full signing-key fingerprint, and use the exact label on the installed image):

```json
{
  "product": "yourwiki",
  "services": ["web", "provider", "conversion", "maintenance"],
  "build_profile": "EXACT_IMAGE_BUILD_PROFILE",
  "repository": "https://github.com/OWNER/REPOSITORY.git",
  "trusted_signers": ["FULL_OPENPGP_FINGERPRINT"],
  "compose_files": ["/absolute/path/to/installation/compose.yaml", "/absolute/path/to/installation/compose.override.yaml"],
  "project_directory": "/absolute/path/to/installation",
  "override_file": "/absolute/path/to/installation/compose.override.yaml"
}
```

Add these lines to the existing `.env` without replacing its other settings, using the real absolute paths and reviewed image:

```dotenv
UPDATER_PROJECT_DIR=/absolute/path/to/installation
UPDATER_TRUST_DIR=/absolute/path/to/trusted-gnupg
YOURWORKSPACE_UPDATER_IMAGE=ghcr.io/OWNER/yourworkspace-updater:VERSION
```

Create the override only if it does not exist. Use the same `-f` files for all later Compose operations so the selected image remains in effect:

```sh
cd /absolute/path/to/installation
test -e compose.override.yaml || printf '{}\n' > compose.override.yaml
docker compose -f compose.yaml -f compose.override.yaml run --rm updater update
docker compose -f compose.yaml -f compose.override.yaml ps
```

The trust directory must already contain the independently verified release-signing public keys; replace `OWNER` and `VERSION` with the reviewed updater image values. To select a specific signed product release instead of the latest version, append its release tag after `update`. Keep `updater.json` and the override in the installation directory and retain them across kit updates. Do not enable the `updater` profile in `COMPOSE_PROFILES`. The updater only handles the listed services, not unrelated optional profiles.

After setup, `docker compose run --rm updater update` also works from this directory: Compose automatically loads `compose.override.yaml`.

## Integrated identity installation

A maintainer can select the integrated identity bundle when assembling a new install kit: set the product's `YOURTASK_AUTH_MODE`, `YOURDASH_AUTH_MODE`, or `YOURWIKI_AUTH_MODE` to `integrated` and set `INTEGRATED_AUTH_KIT` to a built shared integrated-auth release. The default `external` kit contains no identity image or local identity service. The integrated bundle includes a separate identity database and invitation service for this installation.

Install Docker and Docker Compose on the target. Load the product image, copy the example environment files and configure product-specific settings and HTTPS first. Point a trusted HTTPS reverse proxy for the identity origin to its chosen loopback port; that origin must resolve from browsers and the product container. From the kit directory, run:

```sh
./install-integrated.sh --issuer https://identity.example.org --public-url https://product.example.org --admin-login owner --port 3211
```

The one-shot installer uses the Docker socket only while it runs; Node.js is bundled in its image. A host Node.js 24+ installation may alternatively run `node install-integrated.mjs` with the same arguments. The helper creates and starts the isolated provider, configures its exact OIDC callback, and explicitly binds the generated administrator subject to the product. It writes the initial password to `identity/secrets/bootstrap-password`; protect and back up the identity volumes, keys and installation directory. Complete MFA enrollment before using administrative access. The helper is for a new installation; preserve existing identity data on upgrades. The product continues to use its existing OIDC validation and local authorization.
