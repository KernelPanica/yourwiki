export const yourspaceProvisioningMigration=`
CREATE TABLE yourspace_registrations(user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,created_at INTEGER NOT NULL);
CREATE TABLE yourspace_google_bindings(
 issuer TEXT NOT NULL,subject TEXT NOT NULL,user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
 google_subject TEXT NOT NULL,FOREIGN KEY(issuer,subject) REFERENCES yourspace_identities(issuer,subject) ON DELETE CASCADE
);
`;
