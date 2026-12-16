CREATE TABLE yourspace_login_states (
 state_hash text PRIMARY KEY, browser_hash text NOT NULL,
 encrypted_context text NOT NULL, expires_at bigint NOT NULL
);
CREATE INDEX yourspace_login_expiry ON yourspace_login_states(expires_at);
CREATE TABLE login_attempts (
 key text PRIMARY KEY, attempts integer NOT NULL CHECK(attempts>0), window_start bigint NOT NULL
);
