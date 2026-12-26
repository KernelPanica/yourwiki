/** Preserve customized policy conservatively, including an explicit old 24-hour choice.
 * Existing sessions retain their original deadlines; this changes new logins only. */
export const sessionPolicyMigration = `
UPDATE app_state SET session_hours=336 WHERE id=1 AND session_hours=24
 AND EXISTS(SELECT 1 FROM administration_state WHERE id=1 AND revision=0)
 AND NOT EXISTS(SELECT 1 FROM administration_audit WHERE action='settings.update');
`;
