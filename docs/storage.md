# Storage provider setup

Connections use TypeScript adapters; SMB and SFTP use a profile-selected native Go subprocess. Set up one dedicated location per workspace and do not edit its managed files outside Yourwiki. The administrator's storage credentials authorize the server; every member still passes the wiki's own permission checks. A provider account's sharing permissions do not replace wiki permissions.

## Local

The installer uses `/documents` in Docker, backed by the persistent `documents` volume. The local SQLite database remains separately in `/data/wiki.sqlite3`.

## Google Drive

Create a Google Cloud project, enable the Drive API and Google Sheets API, configure its OAuth consent screen, and create a Web application OAuth client. Add this exact authorized redirect URI:

- `https://YOUR-WIKI-HOST/setup/oauth/callback` for installation.
- `https://YOUR-WIKI-HOST/mounts/google/callback/` for additional Google mounts.

Enter the client ID and secret when prompted. Open the installer-generated URL, authorize your Google account, and return to the terminal. Yourwiki requests `https://www.googleapis.com/auth/drive.file` with offline access and creates a new `Yourwiki` folder. It does not request access to arbitrary existing Drive files. Refresh tokens are encrypted at rest. The installer asks whether to save the
client ID and secret for future mounts (`Y/n`, default yes). This stores a
separate encrypted reusable client, without exposing it to browsers. Choosing
no keeps the current connection credentials but does not save a reusable template.
Unattended setup uses the optional top-level boolean `save_google_oauth_client`;
when omitted it leaves the template unchanged.

For new Google mounts, choose the saved client or enter client credentials,
then authorize with Google and press **Finish connecting** on return. The server
obtains the refresh token; copying one manually is unnecessary. The callback GET
is only a landing page so Strict session cookies can resume on a same-origin
CSRF-protected POST. Authorization is session-bound, uses state and PKCE, and
expires after ten minutes. An empty folder ID creates a new Drive folder.

Your OAuth application's publishing/test-user configuration determines who can authorize and how long its credentials remain valid. Configure the consent screen for your intended deployment. See [Google's web-server OAuth documentation](https://developers.google.com/identity/protocols/oauth2/web-server).

After connecting an existing Drive folder, use its discovery/import controls in the storage settings. Review the selected files and destination permissions before importing. Historical `manage.py scan_storage` commands are not supported by the current server.

## OneDrive

Register a Web application in Microsoft Entra. Select account types appropriate for your Microsoft account/organization, add the same callback path on your public origin, and create a client secret. Enter its client ID, secret, and tenant (`common` by default). Authorize in the browser using the URL printed by setup.

The adapter requests delegated `Files.ReadWrite` and `offline_access`, uses the signed-in account's default drive through Microsoft Graph, and creates a dedicated folder. It supports personal and organizational accounts with an accessible OneDrive. SharePoint site/library selection is not implemented. See [Microsoft's authorization-code flow](https://learn.microsoft.com/en-us/entra/identity-platform/v2-oauth2-auth-code-flow).

## GitHub

Provide `owner/repository`, an existing writable branch, a dedicated relative path prefix, and a fine-grained personal access token with repository Contents read/write permission. Each save is committed through the Contents API; moves update the Git tree in one commit without retaining the old path. Provider Git history is independent of the optional Yourwiki JSON history. Branch protection must permit this token to write to the selected branch. Only files within the prefix are managed; there is no repository checkout or pull-request workflow.

## SMB

Provide server hostname, port (445 by default), existing share and directory, username/password, and optional domain. The server must support SMB2/SMB3 and signing. The selected Go transport connects directly using SMB2 or SMB3; the Docker container needs network access to the share. The installer does not mount it on the host or create a share.

## SFTP

Provide hostname, port (22 by default), existing absolute directory, username, and a password or private key. For key authentication, mount a key file into the setup container and enter its container path; its contents are encrypted into the connection configuration. An encrypted key's passphrase can be supplied interactively.

Also supply a verified server host key in `ssh-ed25519 BASE64...` (or other supported key type) format, obtained from your server administrator. Unknown or changed keys are rejected. Do not rely on an unverified key scan as proof of identity.

## Native network transport and verification

Docker builds `tools/network-transport` with only the selected SMB/SFTP build tags.
A profile without either protocol has no network executable. The runtime has no
Python interpreter or pip environment. Credentials and private keys travel over
private subprocess stdin; they are not arguments or diagnostics. Cancellation
terminates that operation's process. SFTP pins the supplied server public key;
SMB requires message signing. Password/domain and encrypted SFTP key support are
preserved. Existing `network-v1` checksum baselines are accepted when their
original identity and digest still match; new receipts use `network-v2`.

Each listing is limited to 10,000 entries. SMB reads bounded directory pages;
SFTP bounds both response packet size and entry count before accumulation.
Reads/uploads retain the configured export byte limit (maximum 4 GiB), private
local spool files, staged remote writes, an authorization check before commit,
fresh baseline checks, and read-back verification. A remote rename is not an
atomic compare-and-swap against other clients: a writer racing after the final
check remains an optimistic concurrency limitation.

The bridge rejects reported SFTP symlinks and SMB reparse points, validates each
configured-root/path component, and sends SMB metadata requests without link
resolution retries. An SMB server can expose its local Unix symlink as ordinary
file metadata; the client cannot detect a hidden server-side link. This was
observed with the disposable Samba fixture even when `testparm` reported
`follow symlinks = No`. Use a dedicated share whose server-side policy confines
all accessible paths, including server-side links. The tests do not establish
Windows junction/reparse behavior against a live Windows server.

For developer verification, build outside the source tree, then use the cached
(or explicitly pulled) disposable test images. The fixture script creates and
removes its own containers and loopback ports; it never uses an existing share.

```sh
cd tools/network-transport
go test -tags smb,sftp ./...
go build -tags smb,sftp -o /tmp/yourwiki-network .
cd ../..
node tools/release/test-native-network.mjs /tmp/yourwiki-network
node tools/release/test-storage-profiles.mjs
```

The live fixture verifies exact binary create/read/replace, empty and nested
listings, existing-target and stale-baseline conflicts, path/byte limits,
staging cleanup, wrong SFTP host keys and SFTP symlink rejection. It does not
contact external accounts. For a manually built development executable, set
`YOURWIKI_NETWORK_TRANSPORT` to its absolute path; Docker uses
`/opt/yourwiki-network/transport`.

SFTP overwrites use the OpenSSH `posix-rename` extension so an interrupted upload cannot truncate the original. Servers without this extension reject replacement safely. SMB and local storage also replace a completed temporary file atomically.

Opening a legacy file establishes its storage checksum before source editing. A
later save checks both the catalog revision and that checksum; if another client
or the provider changed the file, reload it before saving. Unsaved collaborative
updates remain in the database until the file has been written successfully.

History is disabled by default and controlled by one site-wide flag. Legacy
file/folder/mount overrides are ignored. Previous bytes are stored in
`name.extension.json`; disabling history keeps existing archives downloadable.
Known pre-dispatch rejections roll back history and renames where possible.
Uncertain writes retain recovery artifacts and pause automatic saving; retry
first inspects the original. Preserve DATA_DIR/write-journal together with the
database. See [the write contract](write-contract.md) for provider guarantees,
recovery rules and the limits of optimistic concurrency.

Google Drive objects and folders must be owned by the connected account; shared drives are rejected. OneDrive requires the connected account's personal drive. GitHub uses a private personal repository owned by the token account. Unmanaged/public sharing is rejected. User-approved task2.md supersedes the previous owner-only rule: verified ProviderIdentity accounts receive tracked personal ProviderGrant permissions on Google/OneDrive files and GitHub repositories. Permissions are reconciled after effective ACL changes; revocation failures remain visible and retryable. Folder grants are never created, since they could bypass child exceptions. Local/SFTP/SMB remain under local ACL and server administration.

Users link their OAuth accounts at **Your account → Provider accounts**. Administrators configure encrypted OAuth client credentials there; register the exact callback URLs shown in the UI. The mount's credentials perform sharing operations; profile OAuth uses minimal identity scopes, and its tokens are discarded. Run `python manage.py sync_provider_grants` (or the same command via `docker compose exec web`) to reconcile all receipts after a crash/outage, or schedule it periodically. A pending GitHub invitation must be accepted. Personal private GitHub repositories cannot give read-only collaborator access: these requests fail visibly without granting write. GitHub grants cover the whole repository, not only files visible in Yourwiki.

New invitation registrations must finish `/account/setup/` before accessing
workspace pages, APIs or editor WebSockets. Required accounts cover the root
cloud provider and readable cloud mounts/files. OAuth returns to setup; completion
reconciles grants and requires confirmed provider access. Missing OAuth clients,
failed permissions and pending GitHub invitations keep setup required across
logout/login. Local/SMB/SFTP need only confirmation, without provider OAuth.
Migration0022 adds this persistent flag; existing accounts retain their current
access and can manage identities from the account settings.

Existing provider owners retain ownership even when a local ACL is revoked. Unmounting is blocked until managed receipts are successfully revoked. Do not replace connection credentials with another provider account while revocation is pending. Automatic retries need the original account's permission-management access.
