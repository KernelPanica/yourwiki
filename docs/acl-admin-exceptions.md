# Installation ACL exceptions

`YOURWIKI_ACL_ADMIN_EXCEPTIONS` is an optional installation environment variable containing a JSON object. It is read when a workspace database connection opens, for both HTTP and worker processes. Restart all consumers together when changing it. It is not a user-editable setting, role assignment or authentication configuration. Nothing is persisted to accounts or ACL tables.

Omitting the variable, or using `{}`, preserves current behavior. Only these boolean keys are accepted; omitted keys default to `true`:

| Key | Existing exception retained by `true` |
| --- | --- |
| `simpleRead` | Simple administrator bypasses ordinary resource read ACLs |
| `simpleWrite` | Simple administrator bypasses ordinary resource write ACLs |
| `gigaRead` | Giga administrator bypasses ordinary resource read ACLs |
| `gigaWrite` | Giga administrator bypasses ordinary resource write ACLs |
| `gigaExport` | Giga administrator bypasses site and ancestor/document export prohibitions, after read permission succeeds |

`false` only removes the corresponding exception. Ordinary ownership, explicit user/group grants, inheritance and default policies still apply. It does not impose a new absolute deny when an ordinary ACL grants access. No key can grant a member administrative access. Unknown keys, additional role names, non-boolean values and invalid JSON prevent startup; values such as `"false"`, `0` and `null` are rejected.

To apply ordinary read/write ACLs to both administrator roles and enforce export prohibitions for everyone:

```sh
YOURWIKI_ACL_ADMIN_EXCEPTIONS='{"simpleRead":false,"simpleWrite":false,"gigaRead":false,"gigaWrite":false,"gigaExport":false}'
```

To retain existing read/write administration and enforce export prohibitions for Giga administrators:

```sh
YOURWIKI_ACL_ADMIN_EXCEPTIONS='{"gigaExport":false}'
```

The five switches are independent. `gigaExport:true` never grants read access when `gigaRead:false` and ordinary read ACLs deny it. `simpleRead:false` also makes export require an ordinary read grant. Personal denies and inherited policy selection retain their existing priority once the relevant bypass is removed. With `gigaExport:false`, a site, ancestor or document export prohibition wins over ordinary ACL grants. Missing/inactive users, hidden cutover resources, invalid/cyclic ancestry and trashed resources remain denied before any administrative exception, as before. Request-local snapshot checks use the same installation policy.

This policy does not alter installation-owner verification, API-key ownership, role management or authentication. In the integrated installation the existing live verified Space superadministrator requirement remains intact. Choosing to enable restrictions on an existing installation is an owner decision: test inherited grants before applying it, since administrative workflows and workers can lose access. This change does not apply the example configuration automatically.

Before rolling back, check whether the previous binary supports this variable. Older releases ignore it and use their built-in administrator exceptions. If those exceptions would reopen restricted documents, keep the service isolated until the effective read, write and export permissions have been verified.
