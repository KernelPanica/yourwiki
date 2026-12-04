/** Append-only schema migration: absence of a cutover preserves the legacy import policy. */
export const rcloneCutoverMigration = `
CREATE TABLE rclone_cutovers (
 connection_id TEXT PRIMARY KEY REFERENCES rclone_drive_mounts(connection_id),
 activated_at INTEGER NOT NULL
);
CREATE TABLE rclone_cutover_exclusions (
 connection_id TEXT NOT NULL REFERENCES rclone_drive_mounts(connection_id),
 original_reference TEXT NOT NULL,
 PRIMARY KEY(connection_id,original_reference)
);
CREATE TABLE rclone_cutover_refreshes (
 document_id TEXT PRIMARY KEY REFERENCES documents(id),
 original_fingerprint TEXT NOT NULL,target_fingerprint TEXT NOT NULL,
 digest TEXT NOT NULL,size INTEGER NOT NULL,md5 TEXT NOT NULL,revision INTEGER NOT NULL,
 prepared_at INTEGER NOT NULL
);
CREATE TRIGGER rclone_cutover_refresh_cleanup BEFORE DELETE ON documents
BEGIN DELETE FROM rclone_cutover_refreshes WHERE document_id=OLD.id; END;
CREATE TRIGGER rclone_cutover_epoch AFTER INSERT ON rclone_cutovers
BEGIN UPDATE app_state SET acl_epoch=acl_epoch+1 WHERE id=1; END;
CREATE TRIGGER rclone_cutover_exclusion_epoch AFTER INSERT ON rclone_cutover_exclusions
BEGIN UPDATE app_state SET acl_epoch=acl_epoch+1 WHERE id=1; END;
CREATE TRIGGER rclone_cutover_exclusion_delete_epoch AFTER DELETE ON rclone_cutover_exclusions
BEGIN UPDATE app_state SET acl_epoch=acl_epoch+1 WHERE id=1; END;
`;
