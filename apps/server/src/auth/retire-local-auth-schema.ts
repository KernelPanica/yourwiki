/** YourSpace owns credentials. Keep the legacy NOT NULL column only as a disabled marker.
 * Append-only migration: applied schemas and user IDs/ACL references remain unchanged. */
export const retireLocalAuthMigration=`
UPDATE users SET password_hash='!' WHERE password_hash!='!';
UPDATE users SET can_invite=0 WHERE can_invite!=0;
UPDATE invitations SET revoked=1 WHERE revoked=0;
DELETE FROM password_reset_links;
DELETE FROM google_registration_attempts;
DELETE FROM user_invite_groups;
CREATE TRIGGER users_no_local_password_insert BEFORE INSERT ON users
WHEN NEW.password_hash!='!' BEGIN SELECT RAISE(ABORT,'YOURSPACE_ONLY'); END;
CREATE TRIGGER users_no_local_password_update BEFORE UPDATE OF password_hash ON users
WHEN NEW.password_hash!='!' BEGIN SELECT RAISE(ABORT,'YOURSPACE_ONLY'); END;
`;
