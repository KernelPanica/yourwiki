/** Append-only product migration, with native integer widths for PostgreSQL. */
export function apiKeySchema(postgres=false):string {
 const integer=postgres?'BIGINT':'INTEGER';
 return `CREATE TABLE product_api_keys (
 id TEXT PRIMARY KEY, label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 100),
 token_hash TEXT NOT NULL UNIQUE CHECK(length(token_hash)=64),
 owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 auth_version ${integer} NOT NULL,
 audience TEXT NOT NULL CHECK(audience='yourwiki'),
 operations TEXT NOT NULL,
 created_at ${integer} NOT NULL, expires_at ${integer} NOT NULL,
 revoked_at ${integer}, CHECK(expires_at>created_at)
 );
 CREATE INDEX product_api_keys_owner ON product_api_keys(owner_id);
 `;
}
