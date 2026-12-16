CREATE TABLE sessions (
 token_hash text PRIMARY KEY CHECK(token_hash ~ '^[0-9a-f]{64}$'),
 csrf_hash text NOT NULL CHECK(csrf_hash='!redis' OR csrf_hash ~ '^[0-9a-f]{64}$'),
 user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 auth_version bigint NOT NULL, expires_at bigint NOT NULL
);
CREATE INDEX sessions_user ON sessions(user_id);
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE UNIQUE INDEX sessions_proof ON sessions(csrf_hash) WHERE csrf_hash <> '!redis';
