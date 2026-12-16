// Existing sessions remain valid and have no inferred device or login date.
export const sessionDeviceMigration = `
ALTER TABLE sessions ADD COLUMN device_label TEXT;
ALTER TABLE sessions ADD COLUMN signed_in_at BIGINT;
`;
