import {sessionPolicyMigration} from './auth/session-policy-schema.ts';
import {productTourMigration} from './auth/product-tour-schema.ts';
import {sessionDeviceMigration} from './auth/session-device-schema.ts';
import {apiKeySchema} from './auth/api-key-schema.ts';
import {jobClaimIndexesMigration} from './job-claim-schema.ts';
import {providerOperationTimelineSchema} from './providers/provider-operation-timeline-schema.ts';
import {rcloneCutoverMigration} from './rclone/cutover-schema.ts';
import {yourspaceProvisioningMigration} from './auth/yourspace-provisioning-schema.ts';
import {retireLocalAuthMigration} from './auth/retire-local-auth-schema.ts';
import {yourspaceLoginMigration} from './auth/yourspace-schema.ts';
import {userPurgeMigration} from './administration/user-purge-schema.ts';
import {passwordResetMigration} from './auth/password-reset-schema.ts';
import {monitoringMigration} from './legacy-monitoring-schema.ts';
import {googleWatchMigration} from './providers/google-watch-schema.ts';
import {googleIngressPriorityMigration} from './providers/google-ingress-priority-schema.ts';
import {googleMarkdownRepairMigration} from './providers/google-markdown-repair-schema.ts';
import {markdownEditorMigration} from './text/editor-schema.ts';
import {googleReconciliationMigration} from './providers/google-reconciliation-schema.ts';
import {googleFolderTrashMigration} from './providers/google-folder-trash-schema.ts';
import {backupMigration} from './backups/schema.ts';
import {resourcePurgeCleanupMigration} from './administration/purge-schema.ts';
import {textWorkspaceMigration} from './text/schema.ts';
import {googleStorageMigration,googleStorageExportsMigration} from './providers/google-storage-schema.ts';
import {invitationPermissionsMigration} from './administration/invitation-schema.ts';
import {presenceMigration} from './presence/schema.ts';
import {contentParityMigration} from './content-parity/migration.ts';
import {administrationMigration} from './administration/schema.ts';
/** Immutable migrations: append new versions, never edit applied SQL. */
const core = `
CREATE TABLE app_state (
  id INTEGER PRIMARY KEY CHECK(id=1), acl_epoch INTEGER NOT NULL DEFAULT 0,
  default_policy TEXT NOT NULL, export_disabled INTEGER NOT NULL DEFAULT 0 CHECK(export_disabled IN (0,1))
);
INSERT INTO app_state(id,default_policy) VALUES(1,
  '{"owner":{"read":true,"write":true},"group":{"read":true,"write":false},"everyone":{"read":false,"write":false}}');
CREATE TABLE users (
  id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE, display_name TEXT NOT NULL,
  password_hash TEXT NOT NULL, active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),
  admin_role TEXT NOT NULL DEFAULT 'member' CHECK(admin_role IN ('member','simple','giga')),
  auth_version INTEGER NOT NULL DEFAULT 1
);
CREATE TABLE groups (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE);
CREATE TABLE memberships (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
  PRIMARY KEY(user_id,group_id)
);
CREATE TABLE resources (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('folder','document')),
  parent_id TEXT REFERENCES resources(id) ON DELETE RESTRICT,
  owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE RESTRICT,
  policy TEXT NOT NULL DEFAULT '{}', group_policies TEXT NOT NULL DEFAULT '{}',
  user_policies TEXT NOT NULL DEFAULT '{}', inherit_permissions INTEGER NOT NULL DEFAULT 1 CHECK(inherit_permissions IN (0,1)),
  export_disabled INTEGER NOT NULL DEFAULT 0 CHECK(export_disabled IN (0,1)),
  trashed INTEGER NOT NULL DEFAULT 0 CHECK(trashed IN (0,1)), CHECK(parent_id IS NULL OR parent_id!=id)
);
CREATE INDEX resources_parent ON resources(parent_id);
CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY, csrf_hash TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  auth_version INTEGER NOT NULL, expires_at INTEGER NOT NULL
);
CREATE INDEX sessions_expiry ON sessions(expires_at);
CREATE TABLE login_attempts (key TEXT PRIMARY KEY, attempts INTEGER NOT NULL, window_start INTEGER NOT NULL);
`;

// Triggers make invalidation atomic even across worker/server connections.
const epochTriggers = ['users', 'groups', 'memberships', 'resources'].flatMap(table =>
  ['INSERT', 'UPDATE', 'DELETE'].map(operation => `
CREATE TRIGGER ${table}_${operation.toLowerCase()}_acl AFTER ${operation} ON ${table}
BEGIN UPDATE app_state SET acl_epoch=acl_epoch+1 WHERE id=1; END;`)
).join('\n') + `
CREATE TRIGGER settings_acl AFTER UPDATE OF default_policy,export_disabled ON app_state
BEGIN UPDATE app_state SET acl_epoch=acl_epoch+1 WHERE id=1; END;
`;

const authInvalidation = `
CREATE TRIGGER users_auth AFTER UPDATE OF password_hash,active ON users
WHEN OLD.password_hash != NEW.password_hash OR OLD.active != NEW.active
BEGIN UPDATE users SET auth_version=auth_version+1 WHERE id=NEW.id; END;
`;
const authSettings = `
ALTER TABLE app_state ADD COLUMN session_hours INTEGER NOT NULL DEFAULT 24 CHECK(session_hours BETWEEN 1 AND 720);
ALTER TABLE app_state ADD COLUMN login_attempts INTEGER NOT NULL DEFAULT 10 CHECK(login_attempts BETWEEN 1 AND 100);
ALTER TABLE app_state ADD COLUMN login_window_minutes INTEGER NOT NULL DEFAULT 15 CHECK(login_window_minutes BETWEEN 1 AND 1440);
`;
const jobs = `
CREATE TABLE jobs (
  id TEXT PRIMARY KEY, kind TEXT NOT NULL, dedupe_key TEXT NOT NULL, payload TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','succeeded','failed')),
  available_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
  max_attempts INTEGER NOT NULL CHECK(max_attempts BETWEEN 1 AND 100),
  lease_token TEXT, lease_until INTEGER, error_code TEXT, created_at INTEGER NOT NULL,
  UNIQUE(kind,dedupe_key)
);
CREATE INDEX jobs_claim ON jobs(state,available_at,lease_until);
`;
const documents = `
CREATE TABLE documents (
  id TEXT PRIMARY KEY REFERENCES resources(id) ON DELETE RESTRICT,
  title TEXT NOT NULL, format TEXT NOT NULL, local_revision INTEGER NOT NULL DEFAULT 0,
  published_revision INTEGER, provider_revision INTEGER, preview_generation INTEGER NOT NULL DEFAULT 0,
  preview_job_id TEXT REFERENCES jobs(id), created_at INTEGER NOT NULL
);
CREATE TABLE document_versions (
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL, digest TEXT NOT NULL, size INTEGER NOT NULL CHECK(size>=0),
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT, created_at INTEGER NOT NULL,
  PRIMARY KEY(document_id,revision)
);
CREATE TABLE previews (
  document_id TEXT NOT NULL, revision INTEGER NOT NULL, manifest_digest TEXT NOT NULL,
  converter_version TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY(document_id,revision),
  FOREIGN KEY(document_id,revision) REFERENCES document_versions(document_id,revision) ON DELETE RESTRICT
);
CREATE TABLE preview_manifests (
  manifest_digest TEXT PRIMARY KEY, document_id TEXT NOT NULL, revision INTEGER NOT NULL,
  converter_version TEXT NOT NULL, created_at INTEGER NOT NULL,
  FOREIGN KEY(document_id,revision) REFERENCES document_versions(document_id,revision) ON DELETE RESTRICT
);
CREATE TABLE recovery_copies (
  id TEXT PRIMARY KEY, document_id TEXT REFERENCES documents(id) ON DELETE RESTRICT,
  intended_document_id TEXT NOT NULL, author_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  digest TEXT NOT NULL, size INTEGER NOT NULL, reason TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, document_id TEXT NOT NULL,
  payload TEXT NOT NULL, created_at INTEGER NOT NULL
);
`;
const workerSlots = `
CREATE TABLE worker_slots (
  name TEXT PRIMARY KEY, token TEXT NOT NULL, lease_until INTEGER NOT NULL
);
`;
const uploads = `
CREATE TABLE uploads (
  id TEXT PRIMARY KEY, owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  metadata TEXT NOT NULL, size INTEGER NOT NULL CHECK(size>=0), chunk_bytes INTEGER NOT NULL CHECK(chunk_bytes>0), offset INTEGER NOT NULL DEFAULT 0,
  state TEXT NOT NULL DEFAULT 'active' CHECK(state IN ('active','completed','cancelled','expired')),
  result TEXT, cleanup_at INTEGER, lease_token TEXT, lease_until INTEGER, expires_at INTEGER NOT NULL, created_at INTEGER NOT NULL
);
CREATE INDEX uploads_reservations ON uploads(state,expires_at,owner_id);
CREATE TABLE upload_chunks (
  upload_id TEXT NOT NULL REFERENCES uploads(id) ON DELETE CASCADE,
  offset INTEGER NOT NULL, digest TEXT NOT NULL, size INTEGER NOT NULL CHECK(size>0), storage_id TEXT NOT NULL,
  PRIMARY KEY(upload_id,offset)
);
`;
const pdfLayers = `
CREATE TABLE pdf_layer_versions (
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE RESTRICT,
  revision INTEGER NOT NULL CHECK(revision>0), base_revision INTEGER NOT NULL,
  digest TEXT NOT NULL, size INTEGER NOT NULL CHECK(size>=0),
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT, created_at INTEGER NOT NULL,
  PRIMARY KEY(document_id,revision),
  FOREIGN KEY(document_id,base_revision) REFERENCES document_versions(document_id,revision) ON DELETE RESTRICT
);
`;
const saveJournal = `
CREATE TABLE save_operations (
  id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE RESTRICT,
  author_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  base_revision INTEGER NOT NULL CHECK(base_revision>0), base_digest TEXT NOT NULL,
  digest TEXT NOT NULL, size INTEGER NOT NULL CHECK(size>=0),
  state TEXT NOT NULL CHECK(state IN ('staged','saved','conflict','denied')),
  receipt TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
  CHECK((state='saved' AND receipt IS NOT NULL) OR (state!='saved' AND receipt IS NULL))
);
CREATE INDEX save_operations_pending ON save_operations(state,author_id);
`;
const officeSessions = `
CREATE TABLE office_sessions (
 id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE RESTRICT,
 base_revision INTEGER NOT NULL, base_digest TEXT NOT NULL,
 expires_at INTEGER NOT NULL, superseded INTEGER NOT NULL DEFAULT 0 CHECK(superseded IN (0,1)),
 lock_value TEXT NOT NULL DEFAULT '', lock_expires_at INTEGER NOT NULL DEFAULT 0,
 pending_operation_id TEXT REFERENCES save_operations(id) ON DELETE RESTRICT,
 error_code TEXT, created_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX office_current ON office_sessions(document_id) WHERE superseded=0;
CREATE TABLE office_tokens (
 token_hash TEXT PRIMARY KEY, office_session_id TEXT NOT NULL REFERENCES office_sessions(id) ON DELETE CASCADE,
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 browser_session_hash TEXT NOT NULL, writable INTEGER NOT NULL CHECK(writable IN (0,1)), expires_at INTEGER NOT NULL
);
CREATE INDEX office_tokens_expiry ON office_tokens(expires_at);
ALTER TABLE save_operations ADD COLUMN office_session_id TEXT REFERENCES office_sessions(id) ON DELETE RESTRICT;
`;
const officeIngress = `
CREATE TABLE office_ingress (
 id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE RESTRICT,
 office_session_id TEXT NOT NULL REFERENCES office_sessions(id) ON DELETE RESTRICT,
 author_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 base_revision INTEGER NOT NULL, base_digest TEXT NOT NULL, lock_value TEXT NOT NULL,
 declared_size INTEGER, reserved_bytes INTEGER NOT NULL CHECK(reserved_bytes>=0),
 state TEXT NOT NULL CHECK(state IN ('receiving','prepared','committed','failed','discarded')),
 digest TEXT, size INTEGER, lease_token TEXT NOT NULL, lease_until INTEGER NOT NULL,
 created_at INTEGER NOT NULL, error_code TEXT,
 CHECK((digest IS NULL AND size IS NULL) OR (digest IS NOT NULL AND size>=0))
);
CREATE UNIQUE INDEX office_receiving ON office_ingress(document_id) WHERE state='receiving';
CREATE INDEX office_ingress_budget ON office_ingress(state,author_id);
`;
const officeCleanup = `
CREATE TABLE office_ingress_cleanup (
 id TEXT PRIMARY KEY REFERENCES office_ingress(id) ON DELETE CASCADE,
 token TEXT NOT NULL, lease_until INTEGER NOT NULL
);
ALTER TABLE save_operations ADD COLUMN cancelled_at INTEGER;
CREATE INDEX save_operations_retained ON save_operations(author_id,size) WHERE state!='saved' AND cancelled_at IS NULL;
CREATE INDEX office_ingress_retained ON office_ingress(reserved_bytes,state,author_id)
 WHERE reserved_bytes>0 OR state IN ('receiving','prepared') OR (state='failed' AND digest IS NOT NULL);
`;
const officeRecovery = `
CREATE INDEX office_ingress_recovery ON office_ingress(document_id,id)
 WHERE state='receiving' OR (state IN ('prepared','failed') AND digest IS NOT NULL);
`;
const officePrepared = `
CREATE TABLE office_prepared (
 id TEXT PRIMARY KEY, document_id TEXT NOT NULL REFERENCES documents(id),
 source_revision INTEGER NOT NULL, source_digest TEXT NOT NULL, format TEXT NOT NULL, converter_version TEXT NOT NULL,
 state TEXT NOT NULL CHECK(state IN ('creating','ready','failed','deleting')),
 digest TEXT, size INTEGER, reserved_bytes INTEGER NOT NULL CHECK(reserved_bytes>=0),
 lease_token TEXT NOT NULL, lease_until INTEGER NOT NULL, created_at INTEGER NOT NULL, last_access_at INTEGER NOT NULL, error_code TEXT,
 CHECK((digest IS NULL AND size IS NULL) OR (digest IS NOT NULL AND size>=0))
);
ALTER TABLE office_sessions ADD COLUMN prepared_id TEXT REFERENCES office_prepared(id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX office_prepared_current ON office_prepared(document_id,source_revision,source_digest,format,converter_version) WHERE state IN ('creating','ready');
CREATE INDEX office_prepared_cleanup ON office_prepared(state,lease_until,last_access_at);
`;
const officePreparedBindings = `
CREATE INDEX office_sessions_prepared ON office_sessions(prepared_id) WHERE prepared_id IS NOT NULL;
`;
const officeSaveIntents = `
CREATE TABLE office_save_intents (
 tag TEXT PRIMARY KEY, office_session_id TEXT NOT NULL REFERENCES office_sessions(id) ON DELETE CASCADE,
 browser_session_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
 author_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 created_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, confirmed INTEGER NOT NULL DEFAULT 0 CHECK(confirmed IN (0,1))
);
CREATE INDEX office_save_intents_pending ON office_save_intents(browser_session_hash,confirmed,expires_at);
CREATE INDEX office_save_intents_expiry ON office_save_intents(expires_at);
ALTER TABLE office_ingress ADD COLUMN client_tag TEXT;
ALTER TABLE office_ingress ADD COLUMN committed_revision INTEGER CHECK(committed_revision>=1);
CREATE INDEX office_ingress_client_tag ON office_ingress(office_session_id,client_tag) WHERE client_tag IS NOT NULL;
`;
const officeOpenings = `
CREATE TABLE office_openings (
 browser_session_hash TEXT NOT NULL REFERENCES sessions(token_hash) ON DELETE CASCADE,
 open_id TEXT NOT NULL, document_id TEXT REFERENCES documents(id) ON DELETE SET NULL,
 state TEXT NOT NULL CHECK(state IN ('pending','ready','cancelled')),
 office_session_id TEXT REFERENCES office_sessions(id) ON DELETE SET NULL,
 capability_hash TEXT, created_at INTEGER NOT NULL,
 PRIMARY KEY(browser_session_hash,open_id)
);
CREATE INDEX sessions_csrf_lookup ON sessions(csrf_hash);
CREATE INDEX office_openings_pending ON office_openings(created_at) WHERE state='pending';
`;
const officeHandoff = `
ALTER TABLE office_openings ADD COLUMN handoff_deadline INTEGER;
ALTER TABLE office_openings ADD COLUMN claimed_at INTEGER;
UPDATE office_openings SET claimed_at=created_at WHERE state='ready';
CREATE INDEX office_openings_capability ON office_openings(capability_hash,office_session_id,browser_session_hash) WHERE capability_hash IS NOT NULL;
CREATE INDEX office_openings_handoff ON office_openings(handoff_deadline) WHERE state='ready' AND claimed_at IS NULL AND handoff_deadline IS NOT NULL;
`;
const documentVisits = `
CREATE TABLE document_visits (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  opened_at INTEGER NOT NULL CHECK(opened_at>=0),
  PRIMARY KEY(user_id,document_id)
);
CREATE INDEX document_visits_recent ON document_visits(user_id,opened_at DESC,document_id DESC);
`;
const versionHistory = `
ALTER TABLE app_state ADD COLUMN history_enabled INTEGER NOT NULL DEFAULT 0 CHECK(history_enabled IN (0,1));
ALTER TABLE app_state ADD COLUMN history_settings_revision INTEGER NOT NULL DEFAULT 0 CHECK(history_settings_revision>=0);
ALTER TABLE app_state ADD COLUMN history_byte_limit INTEGER NOT NULL DEFAULT 42949672960 CHECK(history_byte_limit>0 AND history_byte_limit<=9007199254740991);
ALTER TABLE app_state ADD COLUMN history_entry_limit INTEGER NOT NULL DEFAULT 100000 CHECK(history_entry_limit>0 AND history_entry_limit<=100000);
CREATE TABLE history_entries (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE RESTRICT,
 kind TEXT NOT NULL CHECK(kind IN ('source','pdf-layer')),
 source_revision INTEGER NOT NULL CHECK(source_revision>=1),
 layer_revision INTEGER,
 digest TEXT NOT NULL, size INTEGER NOT NULL CHECK(size>=0),
 title TEXT NOT NULL, format TEXT NOT NULL,
 captured_by TEXT REFERENCES users(id) ON DELETE SET NULL, captured_by_name TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 CHECK((kind='source' AND layer_revision IS NULL) OR (kind='pdf-layer' AND layer_revision IS NOT NULL AND layer_revision>=0))
);
CREATE INDEX history_entries_document ON history_entries(document_id,id DESC);
CREATE TRIGGER history_entries_immutable BEFORE UPDATE OF document_id,kind,source_revision,layer_revision,digest,size,title,format,captured_by_name,created_at ON history_entries BEGIN
 SELECT RAISE(ABORT,'History entries are immutable');
END;
CREATE TABLE history_usage (
 document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,
 total_bytes INTEGER NOT NULL CHECK(total_bytes>=0), entry_count INTEGER NOT NULL CHECK(entry_count>=0)
);
CREATE TRIGGER history_usage_insert AFTER INSERT ON history_entries BEGIN
 INSERT INTO history_usage(document_id,total_bytes,entry_count) VALUES(NEW.document_id,NEW.size,1)
 ON CONFLICT(document_id) DO UPDATE SET total_bytes=total_bytes+NEW.size,entry_count=entry_count+1;
END;
CREATE TRIGGER history_usage_delete AFTER DELETE ON history_entries BEGIN
 UPDATE history_usage SET total_bytes=total_bytes-OLD.size,entry_count=entry_count-1 WHERE document_id=OLD.document_id;
 DELETE FROM history_usage WHERE document_id=OLD.document_id AND entry_count=0;
END;
CREATE TABLE history_settings_changes (
 id INTEGER PRIMARY KEY AUTOINCREMENT, revision INTEGER NOT NULL UNIQUE,
 enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
 author_id TEXT REFERENCES users(id) ON DELETE SET NULL, author_name TEXT NOT NULL,
 created_at INTEGER NOT NULL
);
`;
const historyPreviews = `
CREATE TABLE history_preview_generations (
 entry_id INTEGER NOT NULL REFERENCES history_entries(id) ON DELETE CASCADE,
 converter_version TEXT NOT NULL, generation INTEGER NOT NULL CHECK(generation>=1),
 PRIMARY KEY(entry_id,converter_version)
);
CREATE TABLE history_previews (
 id TEXT PRIMARY KEY,
 entry_id INTEGER NOT NULL REFERENCES history_entries(id) ON DELETE RESTRICT,
 document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE RESTRICT,
 converter_version TEXT NOT NULL, generation INTEGER NOT NULL CHECK(generation>=1),
 source_digest TEXT NOT NULL, source_size INTEGER NOT NULL CHECK(source_size>=0), format TEXT NOT NULL,
 requested_by TEXT REFERENCES users(id) ON DELETE SET NULL,
 job_id TEXT UNIQUE REFERENCES jobs(id) ON DELETE RESTRICT,
 state TEXT NOT NULL CHECK(state IN ('queued','creating','ready','failed','deleting')),
 lease_token TEXT, lease_until INTEGER NOT NULL DEFAULT 0,
 manifest_digest TEXT, manifest_size INTEGER,
 reserved_bytes INTEGER NOT NULL CHECK(reserved_bytes>=0),
 error_code TEXT, created_at INTEGER NOT NULL, last_access_at INTEGER NOT NULL,
 UNIQUE(entry_id,converter_version,generation)
);
CREATE INDEX history_previews_latest ON history_previews(entry_id,converter_version,generation DESC);
CREATE INDEX history_previews_charged ON history_previews(reserved_bytes) WHERE reserved_bytes>0;
CREATE INDEX history_previews_requester ON history_previews(requested_by,state) WHERE state IN ('queued','creating');
CREATE INDEX history_previews_expiry ON history_previews(state,lease_until);
CREATE INDEX history_previews_idle ON history_previews(state,last_access_at);
CREATE TRIGGER history_previews_binding BEFORE UPDATE OF entry_id,document_id,converter_version,generation,source_digest,source_size,format ON history_previews BEGIN
 SELECT RAISE(ABORT,'Historical preview binding is immutable');
END;
`;
const historyRestores = `
CREATE TABLE history_restores (
 id TEXT PRIMARY KEY, author_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE RESTRICT,
 entry_id INTEGER NOT NULL REFERENCES history_entries(id) ON DELETE RESTRICT,
 base_revision INTEGER NOT NULL CHECK(base_revision>=1), base_digest TEXT NOT NULL,
 layer_revision INTEGER NOT NULL CHECK(layer_revision>=0), layer_digest TEXT,
 target_digest TEXT NOT NULL, target_size INTEGER NOT NULL CHECK(target_size>=0),
 format TEXT NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('source','pdf-layer')),
 state TEXT NOT NULL CHECK(state IN ('staged','saved','discarded')),
 receipt TEXT, error_code TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 CHECK((layer_revision=0 AND layer_digest IS NULL) OR (layer_revision>0 AND layer_digest IS NOT NULL)),
 CHECK((state='saved' AND receipt IS NOT NULL) OR (state!='saved' AND receipt IS NULL))
);
CREATE INDEX history_restores_pending ON history_restores(state,author_id);
CREATE INDEX save_operations_document_pending ON save_operations(document_id) WHERE state!='saved' AND cancelled_at IS NULL;
CREATE INDEX uploads_document_pending ON uploads(json_extract(metadata,'$.documentId'),expires_at) WHERE state='active';
CREATE TRIGGER history_restores_binding BEFORE UPDATE OF author_id,document_id,entry_id,base_revision,base_digest,layer_revision,layer_digest,target_digest,target_size,format,kind ON history_restores BEGIN
 SELECT RAISE(ABORT,'Restore binding is immutable');
END;
`;
const legacyHistory = `
CREATE TEMP TABLE history_sequence_before_rebuild(seq INTEGER);
INSERT INTO history_sequence_before_rebuild SELECT seq FROM sqlite_sequence WHERE name='history_entries';
CREATE TABLE history_entries_rebuilt (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE RESTRICT,
 kind TEXT NOT NULL CHECK(kind IN ('source','pdf-layer')),
 source_revision INTEGER NOT NULL CHECK(source_revision>=0),
 layer_revision INTEGER,
 digest TEXT NOT NULL, size INTEGER NOT NULL CHECK(size>=0),
 title TEXT NOT NULL, format TEXT NOT NULL,
 captured_by TEXT REFERENCES users(id) ON DELETE SET NULL, captured_by_name TEXT NOT NULL,
 created_at INTEGER NOT NULL,
 CHECK((kind='source' AND layer_revision IS NULL) OR (kind='pdf-layer' AND layer_revision IS NOT NULL AND layer_revision>=0))
);
INSERT INTO history_entries_rebuilt SELECT * FROM history_entries;
DROP TABLE history_entries;
ALTER TABLE history_entries_rebuilt RENAME TO history_entries;
UPDATE sqlite_sequence SET seq=MAX(seq,COALESCE((SELECT seq FROM history_sequence_before_rebuild),0)) WHERE name='history_entries';
DROP TABLE history_sequence_before_rebuild;
CREATE INDEX history_entries_document ON history_entries(document_id,id DESC);
CREATE TRIGGER history_entries_immutable BEFORE UPDATE OF document_id,kind,source_revision,layer_revision,digest,size,title,format,captured_by_name,created_at ON history_entries BEGIN
 SELECT RAISE(ABORT,'History entries are immutable');
END;
CREATE TRIGGER history_usage_insert AFTER INSERT ON history_entries BEGIN
 INSERT INTO history_usage(document_id,total_bytes,entry_count) VALUES(NEW.document_id,NEW.size,1)
 ON CONFLICT(document_id) DO UPDATE SET total_bytes=total_bytes+NEW.size,entry_count=entry_count+1;
END;
CREATE TRIGGER history_usage_delete AFTER DELETE ON history_entries BEGIN
 UPDATE history_usage SET total_bytes=total_bytes-OLD.size,entry_count=entry_count-1 WHERE document_id=OLD.document_id;
 DELETE FROM history_usage WHERE document_id=OLD.document_id AND entry_count=0;
END;
CREATE TABLE history_legacy_metadata (
 entry_id INTEGER PRIMARY KEY REFERENCES history_entries(id) ON DELETE CASCADE,
 metadata_json TEXT NOT NULL CHECK(json_valid(metadata_json) AND length(CAST(metadata_json AS BLOB))<=65536)
);
CREATE TRIGGER history_legacy_metadata_immutable BEFORE UPDATE ON history_legacy_metadata BEGIN
 SELECT RAISE(ABORT,'Legacy history metadata is immutable');
END;
`;
const historyImports = `
CREATE TABLE history_imports (
 id TEXT PRIMARY KEY, author_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE RESTRICT,
 source_key TEXT NOT NULL, archive_digest TEXT NOT NULL, archive_size INTEGER NOT NULL CHECK(archive_size>0),
 namespace_id TEXT NOT NULL UNIQUE, generation INTEGER NOT NULL DEFAULT 1 CHECK(generation>0),
 state TEXT NOT NULL CHECK(state IN ('pending','receiving','prepared','committed','failed')),
 reserved_bytes INTEGER NOT NULL CHECK(reserved_bytes>=0),
 entry_count INTEGER NOT NULL DEFAULT 0 CHECK(entry_count>=0), total_bytes INTEGER NOT NULL DEFAULT 0 CHECK(total_bytes>=0),
 adoption_started INTEGER NOT NULL DEFAULT 0 CHECK(adoption_started IN (0,1)),
 lease_token TEXT, lease_until INTEGER NOT NULL DEFAULT 0,
 receipt TEXT, error_code TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
 UNIQUE(document_id,source_key,archive_digest),
 CHECK((state='committed' AND receipt IS NOT NULL) OR (state!='committed' AND receipt IS NULL))
);
CREATE INDEX history_imports_reservations ON history_imports(reserved_bytes) WHERE reserved_bytes>0;
CREATE INDEX history_imports_author_pending ON history_imports(author_id,state);
CREATE INDEX history_imports_cleanup ON history_imports(state,lease_until);
CREATE TRIGGER history_imports_binding BEFORE UPDATE OF author_id,document_id,source_key,archive_digest,archive_size ON history_imports BEGIN
 SELECT RAISE(ABORT,'History import binding is immutable');
END;
CREATE TABLE history_import_entries (
 import_id TEXT NOT NULL REFERENCES history_imports(id) ON DELETE CASCADE,
 ordinal INTEGER NOT NULL CHECK(ordinal>=0), digest TEXT NOT NULL, size INTEGER NOT NULL CHECK(size>=0),
 metadata_json TEXT CHECK(metadata_json IS NULL OR (json_valid(metadata_json) AND length(CAST(metadata_json AS BLOB))<=65536)),
 entry_id INTEGER UNIQUE REFERENCES history_entries(id) ON DELETE RESTRICT,
 PRIMARY KEY(import_id,ordinal)
);
CREATE TRIGGER history_import_entries_binding BEFORE UPDATE OF import_id,ordinal,digest,size ON history_import_entries BEGIN
 SELECT RAISE(ABORT,'Staged history binding is immutable');
END;
`;
const historyCatalogue = `
CREATE TABLE history_public_sequence (
 singleton INTEGER PRIMARY KEY CHECK(singleton=1),
 value INTEGER NOT NULL CHECK(typeof(value)='integer' AND value>=0 AND value<=9007199254740991)
);
INSERT INTO history_public_sequence SELECT 1,MAX(COALESCE((SELECT seq FROM sqlite_sequence WHERE name='history_entries'),0),COALESCE((SELECT MAX(id) FROM history_entries),0));
CREATE TRIGGER history_public_sequence_monotonic BEFORE UPDATE OF value ON history_public_sequence WHEN NEW.value<OLD.value BEGIN
 SELECT RAISE(ABORT,'History public sequence is monotonic');
END;
CREATE TRIGGER history_public_sequence_delete_guard BEFORE DELETE ON history_public_sequence BEGIN
 SELECT RAISE(ABORT,'History public sequence is permanent');
END;
ALTER TABLE history_entries ADD COLUMN public_id INTEGER CHECK(public_id IS NULL OR (public_id>0 AND public_id<=9007199254740991));
ALTER TABLE history_entries ADD COLUMN import_id TEXT REFERENCES history_imports(id) ON DELETE RESTRICT;
ALTER TABLE history_entries ADD COLUMN import_ordinal INTEGER CHECK((import_id IS NULL AND import_ordinal IS NULL) OR (import_id IS NOT NULL AND import_ordinal IS NOT NULL AND import_ordinal>=0));
UPDATE history_entries SET public_id=id;
CREATE UNIQUE INDEX history_entries_public_identity ON history_entries(public_id) WHERE public_id IS NOT NULL;
CREATE INDEX history_entries_public_document ON history_entries(document_id,public_id DESC) WHERE import_id IS NULL;
CREATE UNIQUE INDEX history_entries_import_ordinal ON history_entries(import_id,import_ordinal DESC) WHERE import_id IS NOT NULL;
ALTER TABLE history_imports ADD COLUMN catalogue_count INTEGER NOT NULL DEFAULT 0 CHECK(catalogue_count>=0 AND catalogue_count<=100000);
ALTER TABLE history_imports ADD COLUMN catalogue_bytes INTEGER NOT NULL DEFAULT 0 CHECK(catalogue_bytes>=0 AND catalogue_bytes<=9007199254740991);
ALTER TABLE history_imports ADD COLUMN catalogue_ready INTEGER NOT NULL DEFAULT 0 CHECK(catalogue_ready IN (0,1) AND (catalogue_ready=0 OR (catalogue_count=entry_count AND catalogue_bytes=total_bytes)));
ALTER TABLE history_imports ADD COLUMN first_public_id INTEGER CHECK(first_public_id IS NULL OR (first_public_id>0 AND first_public_id<=9007199254740991));
ALTER TABLE history_imports ADD COLUMN last_public_id INTEGER CHECK((first_public_id IS NULL AND last_public_id IS NULL) OR (first_public_id IS NOT NULL AND last_public_id IS NOT NULL AND last_public_id>=first_public_id AND last_public_id<=9007199254740991 AND last_public_id-first_public_id+1=entry_count AND state='committed' AND catalogue_ready=1));
CREATE INDEX history_imports_public_document ON history_imports(document_id,first_public_id DESC) WHERE first_public_id IS NOT NULL AND state='committed';
CREATE UNIQUE INDEX history_imports_public_first ON history_imports(first_public_id) WHERE first_public_id IS NOT NULL;
CREATE UNIQUE INDEX history_imports_public_last ON history_imports(last_public_id) WHERE last_public_id IS NOT NULL;
DROP TRIGGER history_usage_insert;
DROP TRIGGER history_usage_delete;
CREATE TRIGGER history_usage_insert AFTER INSERT ON history_entries WHEN NEW.import_id IS NULL BEGIN
 INSERT INTO history_usage(document_id,total_bytes,entry_count) VALUES(NEW.document_id,NEW.size,1)
 ON CONFLICT(document_id) DO UPDATE SET total_bytes=total_bytes+NEW.size,entry_count=entry_count+1;
END;
CREATE TRIGGER history_usage_delete AFTER DELETE ON history_entries WHEN OLD.import_id IS NULL BEGIN
 UPDATE history_usage SET total_bytes=total_bytes-OLD.size,entry_count=entry_count-1 WHERE document_id=OLD.document_id;
 DELETE FROM history_usage WHERE document_id=OLD.document_id AND entry_count=0;
END;
CREATE TRIGGER history_local_public_insert_guard BEFORE INSERT ON history_entries WHEN NEW.import_id IS NULL AND NEW.public_id IS NOT NULL BEGIN
 SELECT RAISE(ABORT,'Public history identity is allocated internally');
END;
CREATE TRIGGER history_local_public_insert AFTER INSERT ON history_entries WHEN NEW.import_id IS NULL BEGIN
 UPDATE history_public_sequence SET value=MAX(value+1,NEW.id) WHERE singleton=1;
 UPDATE history_entries SET public_id=(SELECT value FROM history_public_sequence WHERE singleton=1) WHERE id=NEW.id;
END;
CREATE TRIGGER history_public_identity_immutable BEFORE UPDATE OF public_id ON history_entries
 WHEN NOT (OLD.public_id IS NULL AND OLD.import_id IS NULL AND NEW.import_id IS NULL AND NEW.public_id=(SELECT value FROM history_public_sequence WHERE singleton=1)) BEGIN
 SELECT RAISE(ABORT,'Public history identity is immutable');
END;
CREATE TRIGGER history_import_identity_immutable BEFORE UPDATE OF import_id,import_ordinal ON history_entries BEGIN
 SELECT RAISE(ABORT,'Canonical import identity is immutable');
END;
CREATE TRIGGER history_import_entry_insert_guard BEFORE INSERT ON history_entries WHEN NEW.import_id IS NOT NULL BEGIN
 SELECT CASE WHEN NEW.public_id IS NOT NULL OR NEW.kind!='source' OR NEW.layer_revision IS NOT NULL OR NEW.captured_by IS NOT NULL OR NOT EXISTS(
  SELECT 1 FROM history_imports i JOIN history_import_entries s ON s.import_id=i.id
  WHERE i.id=NEW.import_id AND i.document_id=NEW.document_id AND i.state IN ('pending','receiving','prepared') AND i.catalogue_ready=0
   AND i.catalogue_count=NEW.import_ordinal AND s.ordinal=NEW.import_ordinal AND s.digest=NEW.digest AND s.size=NEW.size AND s.entry_id IS NULL
 ) THEN RAISE(ABORT,'Invalid private import binding') END;
END;
CREATE TRIGGER history_import_map_identity_immutable BEFORE UPDATE OF entry_id ON history_import_entries BEGIN
 SELECT CASE WHEN OLD.entry_id IS NOT NULL OR NEW.entry_id IS NULL OR NOT EXISTS(
  SELECT 1 FROM history_entries e JOIN history_imports i ON i.id=NEW.import_id
  WHERE e.id=NEW.entry_id AND e.document_id=i.document_id AND e.digest=NEW.digest AND e.size=NEW.size
   AND ((e.import_id=NEW.import_id AND e.import_ordinal=NEW.ordinal) OR (e.import_id IS NULL AND i.catalogue_ready=0))
 ) THEN RAISE(ABORT,'Import receipt identity is immutable') END;
END;
CREATE TRIGGER history_import_entry_count_insert AFTER INSERT ON history_entries WHEN NEW.import_id IS NOT NULL BEGIN
 UPDATE history_import_entries SET entry_id=NEW.id WHERE import_id=NEW.import_id AND ordinal=NEW.import_ordinal;
 UPDATE history_imports SET catalogue_count=catalogue_count+1,catalogue_bytes=catalogue_bytes+NEW.size WHERE id=NEW.import_id;
END;
CREATE TRIGGER history_import_entry_delete_guard BEFORE DELETE ON history_entries WHEN OLD.import_id IS NOT NULL BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM history_imports WHERE id=OLD.import_id AND state='failed') THEN RAISE(ABORT,'Only failed private import records can be removed') END;
END;
CREATE TRIGGER history_import_entry_count_delete AFTER DELETE ON history_entries WHEN OLD.import_id IS NOT NULL BEGIN
 UPDATE history_imports SET catalogue_count=catalogue_count-1,catalogue_bytes=catalogue_bytes-OLD.size WHERE id=OLD.import_id;
END;
CREATE TRIGGER history_import_legacy_delete_guard BEFORE DELETE ON history_legacy_metadata BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM history_entries e JOIN history_imports i ON i.id=e.import_id WHERE e.id=OLD.entry_id AND i.state!='failed') THEN RAISE(ABORT,'Canonical import metadata is immutable') END;
END;
CREATE TRIGGER history_import_generation_guard BEFORE UPDATE OF namespace_id,generation ON history_imports WHEN OLD.catalogue_count>0 BEGIN
 SELECT RAISE(ABORT,'Canonical import generation is immutable until cleanup');
END;
CREATE TRIGGER history_import_ready_guard BEFORE UPDATE OF catalogue_ready ON history_imports WHEN NEW.catalogue_ready=1 AND OLD.catalogue_ready=0 BEGIN
 SELECT CASE WHEN NEW.state!='prepared' OR NEW.entry_count!=(
  SELECT COUNT(*) FROM history_import_entries s JOIN history_entries e ON e.id=s.entry_id JOIN history_legacy_metadata m ON m.entry_id=e.id
  WHERE s.import_id=NEW.id AND e.import_id=NEW.id AND e.import_ordinal=s.ordinal
 ) THEN RAISE(ABORT,'Incomplete canonical import') END;
END;
CREATE TRIGGER history_import_ready_immutable BEFORE UPDATE OF catalogue_ready ON history_imports
 WHEN OLD.catalogue_ready=1 AND NEW.catalogue_ready=0 AND NOT (NEW.state='failed' AND OLD.adoption_started=0 AND NEW.adoption_started=0) BEGIN
 SELECT RAISE(ABORT,'Canonical readiness is immutable after preparation');
END;
CREATE TRIGGER history_import_adoption_immutable BEFORE UPDATE OF adoption_started ON history_imports
 WHEN OLD.adoption_started=1 AND NEW.adoption_started=0 AND NOT (OLD.state='failed' AND OLD.reserved_bytes=0 AND OLD.catalogue_count=0) BEGIN
 SELECT RAISE(ABORT,'Started adoption is immutable until failed cleanup');
END;
CREATE TRIGGER history_import_public_binding_immutable BEFORE UPDATE OF first_public_id,last_public_id ON history_imports WHEN OLD.first_public_id IS NOT NULL BEGIN
 SELECT RAISE(ABORT,'Import public range is immutable');
END;
CREATE TRIGGER history_import_publication_guard BEFORE UPDATE OF state ON history_imports WHEN NEW.state='committed' AND OLD.state!='committed' AND NEW.catalogue_ready=1 BEGIN
 SELECT CASE WHEN OLD.state!='prepared' OR NEW.adoption_started!=1 OR (NEW.entry_count>0 AND (
  NEW.first_public_id IS NULL OR NEW.last_public_id!=(SELECT value FROM history_public_sequence WHERE singleton=1)
  OR NEW.first_public_id<=COALESCE((SELECT MAX(public_id) FROM history_entries WHERE public_id IS NOT NULL),0)
  OR NEW.first_public_id<=COALESCE((SELECT MAX(last_public_id) FROM history_imports WHERE last_public_id IS NOT NULL),0)
 )) THEN RAISE(ABORT,'Invalid canonical publication') END;
END;
CREATE TRIGGER history_import_committed_immutable BEFORE UPDATE OF state,receipt,entry_count,total_bytes,catalogue_count,catalogue_bytes ON history_imports WHEN OLD.state='committed' BEGIN
 SELECT RAISE(ABORT,'Committed import metadata is immutable');
END;
CREATE TRIGGER history_import_usage_publish AFTER UPDATE OF state ON history_imports WHEN NEW.state='committed' AND OLD.state!='committed' AND NEW.catalogue_ready=1 BEGIN
 INSERT INTO history_usage(document_id,total_bytes,entry_count) SELECT NEW.document_id,NEW.total_bytes,NEW.entry_count WHERE NEW.entry_count>0
 ON CONFLICT(document_id) DO UPDATE SET total_bytes=total_bytes+NEW.total_bytes,entry_count=entry_count+NEW.entry_count;
END;
`;
const providerConnections = `
CREATE TABLE provider_connections (
 id TEXT PRIMARY KEY CHECK(length(id) BETWEEN 1 AND 128),
 provider TEXT NOT NULL CHECK(provider IN ('local','google','onedrive','github','smb','sftp')),
 label TEXT NOT NULL CHECK(length(label) BETWEEN 1 AND 200),
 encrypted_config TEXT NOT NULL CHECK(length(encrypted_config) BETWEEN 1 AND 2097152 AND encrypted_config NOT GLOB '*[^A-Za-z0-9_=-]*'),
 revision INTEGER NOT NULL DEFAULT 1 CHECK(typeof(revision)='integer' AND revision BETWEEN 1 AND 9007199254740991),
 enabled INTEGER NOT NULL DEFAULT 1 CHECK(enabled IN (0,1)),created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL
);
CREATE TABLE provider_mounts (
 connection_id TEXT PRIMARY KEY REFERENCES provider_connections(id) ON DELETE RESTRICT,
 path TEXT NOT NULL UNIQUE CHECK(length(path) BETWEEN 1 AND 2048 AND substr(path,1,1)='/'),
 folder_id TEXT UNIQUE REFERENCES resources(id) ON DELETE RESTRICT,
 CHECK((path='/' AND folder_id IS NULL) OR (path!='/' AND folder_id IS NOT NULL))
);
CREATE TRIGGER provider_connection_identity BEFORE UPDATE OF id,provider,created_at ON provider_connections BEGIN
 SELECT RAISE(ABORT,'Provider connection identity is immutable');
END;
CREATE TRIGGER provider_mount_identity BEFORE UPDATE ON provider_mounts BEGIN
 SELECT RAISE(ABORT,'Provider mount identity is immutable');
END;
CREATE TRIGGER provider_mount_folder_insert BEFORE INSERT ON provider_mounts WHEN NEW.folder_id IS NOT NULL BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM resources WHERE id=NEW.folder_id AND kind='folder' AND trashed=0) THEN RAISE(ABORT,'Provider mount requires a folder') END;
END;
CREATE TRIGGER provider_mount_folder_kind BEFORE UPDATE OF kind ON resources WHEN NEW.kind!='folder' AND EXISTS(SELECT 1 FROM provider_mounts WHERE folder_id=OLD.id) BEGIN
 SELECT RAISE(ABORT,'Mounted resource must remain a folder');
END;
CREATE TABLE provider_connection_changes (
 connection_id TEXT NOT NULL REFERENCES provider_connections(id) ON DELETE RESTRICT,
 revision INTEGER NOT NULL CHECK(revision>0),created_at INTEGER NOT NULL,
 PRIMARY KEY(connection_id,revision)
);
CREATE TABLE provider_connection_imports (
 legacy_key TEXT PRIMARY KEY CHECK(length(legacy_key) BETWEEN 1 AND 256),
 connection_id TEXT NOT NULL REFERENCES provider_connections(id) ON DELETE RESTRICT,
 source_fingerprint TEXT NOT NULL CHECK(length(source_fingerprint)=64 AND source_fingerprint NOT GLOB '*[^0-9a-f]*'),
 created_at INTEGER NOT NULL
);
CREATE TRIGGER provider_connection_import_immutable BEFORE UPDATE ON provider_connection_imports BEGIN
 SELECT RAISE(ABORT,'Provider import receipt is immutable');
END;
CREATE TRIGGER provider_connection_import_delete BEFORE DELETE ON provider_connection_imports BEGIN
 SELECT RAISE(ABORT,'Provider import receipt is permanent');
END;
`;
const providerSourceRequests = `
CREATE TABLE provider_source_bindings (
 document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE RESTRICT,
 connection_id TEXT NOT NULL REFERENCES provider_connections(id) ON DELETE RESTRICT,
 kind TEXT NOT NULL DEFAULT 'binary-source' CHECK(kind='binary-source'),
 reference TEXT NOT NULL CHECK(length(reference) BETWEEN 1 AND 4096),
 generation INTEGER NOT NULL DEFAULT 1 CHECK(generation=1),
 fingerprint TEXT NOT NULL CHECK(length(fingerprint) BETWEEN 1 AND 1024),
 confirmed_revision INTEGER NOT NULL,
 created_at INTEGER NOT NULL,
 FOREIGN KEY(document_id,confirmed_revision) REFERENCES document_versions(document_id,revision) ON DELETE RESTRICT
);
CREATE TRIGGER provider_source_identity BEFORE UPDATE OF document_id,connection_id,kind,reference,generation,created_at ON provider_source_bindings BEGIN
 SELECT RAISE(ABORT,'Provider source identity is immutable');
END;
CREATE TABLE provider_delivery_requests (
 document_id TEXT PRIMARY KEY REFERENCES provider_source_bindings(document_id) ON DELETE RESTRICT,
 requested_revision INTEGER NOT NULL,updated_at INTEGER NOT NULL,
 FOREIGN KEY(document_id,requested_revision) REFERENCES document_versions(document_id,revision) ON DELETE RESTRICT
);
CREATE TRIGGER provider_request_monotonic BEFORE UPDATE ON provider_delivery_requests WHEN NEW.document_id!=OLD.document_id OR NEW.requested_revision<OLD.requested_revision BEGIN
 SELECT RAISE(ABORT,'Provider request must advance');
END;
`;
const providerDeliveryAttempts = `
CREATE TABLE provider_delivery_attempts (
 id TEXT PRIMARY KEY,document_id TEXT NOT NULL REFERENCES provider_source_bindings(document_id) ON DELETE RESTRICT,
 revision INTEGER NOT NULL,author_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 digest TEXT NOT NULL CHECK(length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*'),
 size INTEGER NOT NULL CHECK(size BETWEEN 0 AND 4294967296),
 baseline TEXT NOT NULL CHECK(length(baseline) BETWEEN 1 AND 1024),base_revision INTEGER NOT NULL,
 binding_generation INTEGER NOT NULL CHECK(binding_generation=1),connection_revision INTEGER NOT NULL CHECK(connection_revision>0),
 state TEXT NOT NULL CHECK(state IN ('prepared','writing','unknown','confirmed','retryable','conflict','blocked','retired')),
 error_code TEXT CHECK(error_code IS NULL OR (length(error_code) BETWEEN 1 AND 64 AND error_code NOT GLOB '*[^A-Z0-9_]*')),
 receipt_fingerprint TEXT CHECK(receipt_fingerprint IS NULL OR length(receipt_fingerprint) BETWEEN 1 AND 1024),
 lease_job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE RESTRICT,lease_token TEXT NOT NULL,lease_until INTEGER NOT NULL,
 created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,
 FOREIGN KEY(document_id,revision) REFERENCES document_versions(document_id,revision) ON DELETE RESTRICT,
 FOREIGN KEY(document_id,base_revision) REFERENCES document_versions(document_id,revision) ON DELETE RESTRICT,
 CHECK((state='confirmed')=(receipt_fingerprint IS NOT NULL))
);
CREATE UNIQUE INDEX provider_one_unresolved ON provider_delivery_attempts(document_id) WHERE state NOT IN ('confirmed','retired');
CREATE INDEX provider_attempt_document ON provider_delivery_attempts(document_id,created_at,id);
CREATE TRIGGER provider_attempt_source BEFORE INSERT ON provider_delivery_attempts BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM document_versions v JOIN provider_source_bindings b ON b.document_id=v.document_id JOIN provider_connections c ON c.id=b.connection_id WHERE v.document_id=NEW.document_id AND v.revision=NEW.revision AND v.digest=NEW.digest AND v.size=NEW.size AND v.author_id=NEW.author_id AND b.fingerprint=NEW.baseline AND b.confirmed_revision=NEW.base_revision AND b.generation=NEW.binding_generation AND c.revision=NEW.connection_revision AND c.enabled=1) THEN RAISE(ABORT,'Provider attempt source mismatch') END;
 SELECT CASE WHEN NEW.state!='prepared' THEN RAISE(ABORT,'Provider attempt must start prepared') END;
END;
CREATE TRIGGER provider_attempt_identity BEFORE UPDATE OF id,document_id,revision,author_id,digest,size,baseline,base_revision,binding_generation,connection_revision,created_at ON provider_delivery_attempts BEGIN
 SELECT RAISE(ABORT,'Provider attempt identity is immutable');
END;
CREATE TRIGGER provider_attempt_transition BEFORE UPDATE OF state ON provider_delivery_attempts WHEN NEW.state!=OLD.state AND NOT (
 (OLD.state='prepared' AND NEW.state IN ('writing','blocked','conflict')) OR
 (OLD.state='writing' AND NEW.state IN ('unknown','confirmed','retryable','conflict','blocked')) OR
 (OLD.state='unknown' AND NEW.state IN ('confirmed','retryable','conflict','blocked')) OR
 (OLD.state IN ('retryable','blocked') AND NEW.state='retired')
) BEGIN SELECT RAISE(ABORT,'Invalid provider attempt transition'); END;
CREATE TRIGGER provider_attempt_terminal BEFORE UPDATE ON provider_delivery_attempts WHEN OLD.state IN ('confirmed','retired') BEGIN
 SELECT RAISE(ABORT,'Provider receipt is immutable');
END;
CREATE TRIGGER provider_attempt_delete BEFORE DELETE ON provider_delivery_attempts BEGIN
 SELECT RAISE(ABORT,'Provider attempt is retained');
END;
`;
const providerDeliveryRecoveryIndex = `
CREATE INDEX provider_delivery_recovery ON provider_delivery_attempts(lease_until,created_at,id) WHERE state IN ('prepared','writing','unknown');
`;
const providerDeliveryRequestJob = `
ALTER TABLE provider_delivery_requests ADD COLUMN delivery_job_id TEXT REFERENCES jobs(id) ON DELETE RESTRICT;
UPDATE provider_delivery_requests SET delivery_job_id=(SELECT id FROM jobs WHERE kind='provider.deliver' AND dedupe_key=provider_delivery_requests.document_id||':'||provider_delivery_requests.requested_revision);
`;
const providerVersionOrigins = `
DROP TRIGGER provider_attempt_source;
CREATE TABLE document_versions_rebuilt (
 document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE RESTRICT,
 revision INTEGER NOT NULL,digest TEXT NOT NULL,size INTEGER NOT NULL CHECK(size>=0),
 author_id TEXT REFERENCES users(id) ON DELETE RESTRICT,created_at INTEGER NOT NULL,
 PRIMARY KEY(document_id,revision)
);
INSERT INTO document_versions_rebuilt SELECT * FROM document_versions;
DROP TABLE document_versions;
ALTER TABLE document_versions_rebuilt RENAME TO document_versions;
`+providerDeliveryAttempts.slice(providerDeliveryAttempts.indexOf('CREATE TRIGGER provider_attempt_source'),providerDeliveryAttempts.indexOf('CREATE TRIGGER provider_attempt_identity'))+`
CREATE UNIQUE INDEX provider_binding_connection ON provider_source_bindings(document_id,connection_id);
CREATE TABLE document_provider_origins (
 document_id TEXT NOT NULL,revision INTEGER NOT NULL CHECK(revision>0),
 connection_id TEXT NOT NULL REFERENCES provider_connections(id) ON DELETE RESTRICT,
 fingerprint TEXT NOT NULL CHECK(length(fingerprint) BETWEEN 1 AND 1024),
 observed_at INTEGER NOT NULL CHECK(observed_at>=0),
 PRIMARY KEY(document_id,revision),
 FOREIGN KEY(document_id,revision) REFERENCES document_versions(document_id,revision) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED,
 FOREIGN KEY(document_id,connection_id) REFERENCES provider_source_bindings(document_id,connection_id) ON DELETE RESTRICT DEFERRABLE INITIALLY DEFERRED
);
CREATE TRIGGER provider_origin_insert BEFORE INSERT ON document_provider_origins BEGIN
 SELECT CASE WHEN EXISTS(SELECT 1 FROM document_versions WHERE document_id=NEW.document_id AND revision=NEW.revision) THEN RAISE(ABORT,'Provider origin must precede source version') END;
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM documents d JOIN resources r ON r.id=d.id JOIN provider_connections c ON c.id=NEW.connection_id WHERE d.id=NEW.document_id AND d.local_revision+1=NEW.revision AND r.trashed=0 AND c.enabled=1) THEN RAISE(ABORT,'Provider origin context mismatch') END;
END;
CREATE TRIGGER provider_origin_immutable BEFORE UPDATE ON document_provider_origins BEGIN
 SELECT RAISE(ABORT,'Provider origin is immutable');
END;
CREATE TRIGGER provider_origin_delete BEFORE DELETE ON document_provider_origins BEGIN
 SELECT RAISE(ABORT,'Provider origin is retained');
END;
CREATE TRIGGER document_version_origin_insert BEFORE INSERT ON document_versions WHEN (NEW.author_id IS NULL)!=EXISTS(SELECT 1 FROM document_provider_origins WHERE document_id=NEW.document_id AND revision=NEW.revision) BEGIN
 SELECT RAISE(ABORT,'Source author does not match provider origin');
END;
CREATE TRIGGER document_version_origin_author BEFORE UPDATE OF author_id ON document_versions WHEN (NEW.author_id IS NULL)!=EXISTS(SELECT 1 FROM document_provider_origins WHERE document_id=NEW.document_id AND revision=NEW.revision) BEGIN
 SELECT RAISE(ABORT,'Source author does not match provider origin');
END;
`;
const providerIngressInbox = `
CREATE TABLE provider_ingress_snapshots (
 id TEXT PRIMARY KEY,document_id TEXT NOT NULL REFERENCES provider_source_bindings(document_id) ON DELETE RESTRICT,
 generation INTEGER NOT NULL CHECK(generation>0),source_key TEXT NOT NULL CHECK(length(source_key)=64),
 connection_id TEXT NOT NULL REFERENCES provider_connections(id) ON DELETE RESTRICT,
 connection_revision INTEGER NOT NULL CHECK(connection_revision>0),binding_generation INTEGER NOT NULL CHECK(binding_generation>0),
 base_local_revision INTEGER NOT NULL,base_provider_revision INTEGER NOT NULL,base_digest TEXT NOT NULL CHECK(length(base_digest)=64),
 base_fingerprint TEXT NOT NULL,observed_fingerprint TEXT NOT NULL CHECK(length(observed_fingerprint) BETWEEN 1 AND 1024),
 declared_size INTEGER NOT NULL CHECK(declared_size BETWEEN 0 AND 4294967296),observed_at INTEGER NOT NULL,
 namespace_id TEXT NOT NULL UNIQUE,reserved_bytes INTEGER NOT NULL CHECK(reserved_bytes>=0 AND reserved_bytes<=declared_size),
 state TEXT NOT NULL CHECK(state IN ('pending','receiving','staged','conflict','applied','failed','discarding','discarded')),
 digest TEXT CHECK(digest IS NULL OR (length(digest)=64 AND digest NOT GLOB '*[^0-9a-f]*')),size INTEGER,
 error_code TEXT CHECK(error_code IS NULL OR (length(error_code) BETWEEN 1 AND 64 AND error_code NOT GLOB '*[^A-Z0-9_]*')),
 receipt TEXT CHECK(receipt IS NULL OR (json_valid(receipt) AND length(receipt)<=4096)),
 lease_job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE RESTRICT,lease_token TEXT NOT NULL,slot_token TEXT NOT NULL,lease_until INTEGER NOT NULL,
 created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,
 UNIQUE(document_id,generation),
 FOREIGN KEY(document_id,base_local_revision) REFERENCES document_versions(document_id,revision) ON DELETE RESTRICT,
 FOREIGN KEY(document_id,base_provider_revision) REFERENCES document_versions(document_id,revision) ON DELETE RESTRICT,
 CHECK((digest IS NULL AND size IS NULL) OR (digest IS NOT NULL AND size=declared_size)),
 CHECK(state NOT IN ('staged','conflict','applied') OR digest IS NOT NULL),
 CHECK((state='applied')=(receipt IS NOT NULL)),CHECK(state!='discarded' OR reserved_bytes=0)
);
CREATE INDEX provider_ingress_active ON provider_ingress_snapshots(document_id,generation DESC) WHERE state NOT IN ('applied','discarded');
CREATE INDEX provider_ingress_cleanup ON provider_ingress_snapshots(state,updated_at,id) WHERE reserved_bytes>0;
CREATE TABLE provider_ingress_usage(id INTEGER PRIMARY KEY CHECK(id=1),pending_bytes INTEGER NOT NULL CHECK(pending_bytes BETWEEN 0 AND 17179869184));
INSERT INTO provider_ingress_usage VALUES(1,0);
CREATE TRIGGER provider_ingress_insert BEFORE INSERT ON provider_ingress_snapshots BEGIN
 SELECT CASE WHEN NEW.state!='pending' OR NEW.digest IS NOT NULL OR NEW.receipt IS NOT NULL OR NEW.reserved_bytes!=NEW.declared_size THEN RAISE(ABORT,'Ingress must reserve before receiving') END;
 SELECT CASE WHEN (SELECT COUNT(*) FROM provider_ingress_snapshots WHERE document_id=NEW.document_id AND state NOT IN ('applied','discarded'))>=15 THEN RAISE(ABORT,'Ingress quota') END;
END;
CREATE TRIGGER provider_ingress_identity BEFORE UPDATE OF id,document_id,generation,source_key,connection_id,connection_revision,binding_generation,base_local_revision,base_provider_revision,base_digest,base_fingerprint,observed_fingerprint,declared_size,observed_at,namespace_id,created_at ON provider_ingress_snapshots BEGIN SELECT RAISE(ABORT,'Ingress identity is immutable'); END;
CREATE TRIGGER provider_ingress_bytes BEFORE UPDATE OF digest,size ON provider_ingress_snapshots WHEN OLD.digest IS NOT NULL BEGIN SELECT RAISE(ABORT,'Ingress bytes are immutable'); END;
CREATE TRIGGER provider_ingress_transition BEFORE UPDATE OF state ON provider_ingress_snapshots WHEN NEW.state!=OLD.state AND NOT (
 (OLD.state='pending' AND NEW.state IN ('receiving','failed','discarding')) OR
 (OLD.state='receiving' AND NEW.state IN ('staged','conflict','failed','discarding')) OR
 (OLD.state='staged' AND NEW.state IN ('conflict','applied','discarding')) OR
 (OLD.state='conflict' AND NEW.state IN ('applied','discarding')) OR
 (OLD.state='failed' AND NEW.state='discarding') OR (OLD.state='discarding' AND NEW.state='discarded')) BEGIN SELECT RAISE(ABORT,'Invalid ingress transition'); END;
CREATE TRIGGER provider_ingress_reservation BEFORE UPDATE OF reserved_bytes ON provider_ingress_snapshots WHEN NEW.reserved_bytes!=OLD.reserved_bytes AND (NEW.reserved_bytes!=0 OR NEW.state NOT IN ('applied','discarded')) BEGIN SELECT RAISE(ABORT,'Ingress reservation is retained until cleanup'); END;
CREATE TRIGGER provider_ingress_delete BEFORE DELETE ON provider_ingress_snapshots BEGIN SELECT RAISE(ABORT,'Ingress receipt is retained'); END;
CREATE TRIGGER provider_ingress_terminal BEFORE UPDATE ON provider_ingress_snapshots WHEN OLD.state='discarded' OR (OLD.state='applied' AND (NEW.state!='applied' OR NEW.digest!=OLD.digest OR NEW.receipt!=OLD.receipt)) BEGIN SELECT RAISE(ABORT,'Ingress receipt is immutable'); END;
CREATE TRIGGER provider_ingress_usage_insert AFTER INSERT ON provider_ingress_snapshots BEGIN UPDATE provider_ingress_usage SET pending_bytes=pending_bytes+NEW.reserved_bytes WHERE id=1; END;
CREATE TRIGGER provider_ingress_usage_update AFTER UPDATE OF reserved_bytes ON provider_ingress_snapshots BEGIN UPDATE provider_ingress_usage SET pending_bytes=pending_bytes+NEW.reserved_bytes-OLD.reserved_bytes WHERE id=1; END;
`;
const providerIngressScheduling = `
CREATE TABLE provider_sync_checks (
 document_id TEXT PRIMARY KEY REFERENCES provider_source_bindings(document_id) ON DELETE RESTRICT,
 sequence INTEGER NOT NULL CHECK(sequence>0),due_at INTEGER NOT NULL CHECK(due_at>=0),
 job_id TEXT NOT NULL REFERENCES jobs(id) ON DELETE RESTRICT
);
CREATE TABLE provider_sync_cursor(id INTEGER PRIMARY KEY CHECK(id=1),after_document_id TEXT);
INSERT INTO provider_sync_cursor VALUES(1,NULL);
`;
const providerSyncActions = `
CREATE TABLE provider_sync_actions (
 id TEXT PRIMARY KEY,document_id TEXT NOT NULL REFERENCES provider_source_bindings(document_id) ON DELETE RESTRICT,
 kind TEXT NOT NULL CHECK(kind IN ('check','apply','discard')),
 author_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,session_hash TEXT NOT NULL CHECK(length(session_hash)=64 AND session_hash NOT GLOB '*[^0-9a-f]*'),
 base_local_revision INTEGER NOT NULL CHECK(base_local_revision>0),base_provider_revision INTEGER NOT NULL CHECK(base_provider_revision>0),
 snapshot_id TEXT REFERENCES provider_ingress_snapshots(id) ON DELETE RESTRICT,
 connection_revision INTEGER NOT NULL CHECK(connection_revision>0),binding_generation INTEGER NOT NULL CHECK(binding_generation>0),
 job_id TEXT NOT NULL UNIQUE REFERENCES jobs(id) ON DELETE RESTRICT,
 state TEXT NOT NULL CHECK(state IN ('queued','done','refused')),error_code TEXT,
 created_at INTEGER NOT NULL,completed_at INTEGER,
 FOREIGN KEY(document_id,base_local_revision) REFERENCES document_versions(document_id,revision) ON DELETE RESTRICT,
 FOREIGN KEY(document_id,base_provider_revision) REFERENCES document_versions(document_id,revision) ON DELETE RESTRICT,
 CHECK(kind='check' OR snapshot_id IS NOT NULL),
 CHECK((state='queued' AND completed_at IS NULL AND error_code IS NULL) OR (state='done' AND completed_at IS NOT NULL AND error_code IS NULL) OR (state='refused' AND completed_at IS NOT NULL AND error_code IS NOT NULL)),
 CHECK(error_code IS NULL OR (length(error_code) BETWEEN 1 AND 64 AND error_code NOT GLOB '*[^A-Z0-9_]*'))
);
CREATE UNIQUE INDEX provider_sync_action_pending ON provider_sync_actions(document_id) WHERE state='queued';
CREATE TRIGGER provider_sync_action_insert BEFORE INSERT ON provider_sync_actions WHEN NEW.state!='queued' OR (NEW.snapshot_id IS NOT NULL AND NOT EXISTS(SELECT 1 FROM provider_ingress_snapshots WHERE id=NEW.snapshot_id AND document_id=NEW.document_id)) BEGIN SELECT RAISE(ABORT,'Invalid sync action context'); END;
CREATE TRIGGER provider_sync_action_identity BEFORE UPDATE OF id,document_id,kind,author_id,session_hash,base_local_revision,base_provider_revision,snapshot_id,connection_revision,binding_generation,job_id,created_at ON provider_sync_actions BEGIN SELECT RAISE(ABORT,'Sync action identity is immutable'); END;
CREATE TRIGGER provider_sync_action_terminal BEFORE UPDATE ON provider_sync_actions WHEN OLD.state!='queued' BEGIN SELECT RAISE(ABORT,'Sync action receipt is immutable'); END;
CREATE TRIGGER provider_sync_action_delete BEFORE DELETE ON provider_sync_actions BEGIN SELECT RAISE(ABORT,'Sync action receipt is retained'); END;
`;
const providerAcceptedJobIndex = `
CREATE INDEX provider_ingress_applied_job ON provider_ingress_snapshots(lease_job_id,generation DESC) WHERE state='applied';
`;
const providerOAuthRefreshes = `
CREATE TABLE provider_oauth_refreshes (
 connection_id TEXT PRIMARY KEY REFERENCES provider_connections(id) ON DELETE RESTRICT,
 connection_revision INTEGER NOT NULL CHECK(connection_revision>0),
 refresh_hash TEXT NOT NULL CHECK(length(refresh_hash)=64 AND refresh_hash NOT GLOB '*[^0-9a-f]*'),
 request_id TEXT NOT NULL UNIQUE CHECK(length(request_id)=36),owner_token TEXT NOT NULL CHECK(length(owner_token)=36),
 state TEXT NOT NULL CHECK(state IN ('reserved','dispatched','complete','unknown')),
 lease_until INTEGER NOT NULL,created_at INTEGER NOT NULL CHECK(created_at>=0),updated_at INTEGER NOT NULL CHECK(updated_at>=created_at),
 CHECK(lease_until=created_at+60000)
);
CREATE TRIGGER provider_oauth_refresh_insert BEFORE INSERT ON provider_oauth_refreshes WHEN NEW.state!='reserved' OR NOT EXISTS(SELECT 1 FROM provider_connections WHERE id=NEW.connection_id AND provider='google' AND enabled=1 AND revision=NEW.connection_revision) BEGIN SELECT RAISE(ABORT,'Invalid OAuth refresh context'); END;
CREATE TRIGGER provider_oauth_refresh_update BEFORE UPDATE ON provider_oauth_refreshes BEGIN
 SELECT CASE WHEN NEW.connection_id!=OLD.connection_id THEN RAISE(ABORT,'OAuth connection is immutable') END;
 SELECT CASE WHEN NEW.request_id=OLD.request_id AND (NEW.connection_revision!=OLD.connection_revision OR NEW.owner_token!=OLD.owner_token OR NEW.refresh_hash!=OLD.refresh_hash OR NEW.created_at!=OLD.created_at OR NEW.lease_until!=OLD.lease_until OR OLD.state IN ('complete','unknown') OR NOT ((OLD.state='reserved' AND NEW.state IN ('dispatched','complete')) OR (OLD.state='dispatched' AND NEW.state IN ('complete','unknown')))) THEN RAISE(ABORT,'Invalid OAuth refresh transition') END;
 SELECT CASE WHEN NEW.request_id!=OLD.request_id AND (NEW.state!='reserved' OR NOT (OLD.state='complete' OR (OLD.state IN ('dispatched','unknown') AND NEW.refresh_hash!=OLD.refresh_hash) OR (OLD.state='reserved' AND (NEW.connection_revision!=OLD.connection_revision OR NEW.created_at>=OLD.lease_until))) OR NOT EXISTS(SELECT 1 FROM provider_connections WHERE id=NEW.connection_id AND provider='google' AND enabled=1 AND revision=NEW.connection_revision)) THEN RAISE(ABORT,'OAuth refresh is unresolved') END;
END;
CREATE TRIGGER provider_oauth_refresh_delete BEFORE DELETE ON provider_oauth_refreshes BEGIN SELECT RAISE(ABORT,'OAuth refresh outcome is retained'); END;
`;
const providerGoogleGrantImports = `
CREATE TABLE provider_google_grant_imports (
 legacy_key TEXT PRIMARY KEY CHECK(length(legacy_key) BETWEEN 1 AND 256),
 connection_legacy_key TEXT NOT NULL REFERENCES provider_connection_imports(legacy_key) ON DELETE RESTRICT,
 connection_id TEXT NOT NULL REFERENCES provider_connections(id) ON DELETE RESTRICT,
 reference TEXT NOT NULL CHECK(length(reference) BETWEEN 1 AND 256 AND reference NOT GLOB '*[^A-Za-z0-9_-]*'),
 object_key TEXT NOT NULL CHECK(length(object_key)=64 AND object_key NOT GLOB '*[^0-9a-f]*'),
 legacy_user_key TEXT CHECK(legacy_user_key IS NULL OR length(legacy_user_key) BETWEEN 1 AND 256),
 recipient TEXT NOT NULL CHECK(length(recipient)<=320),
 desired_role TEXT NOT NULL CHECK(desired_role IN ('','read','write')),
 applied_role TEXT NOT NULL CHECK(applied_role IN ('','read','write')),
 permission_id TEXT NOT NULL CHECK(length(permission_id)<=255),
 status TEXT NOT NULL CHECK(status IN ('pending','synced','failed','revoked')),
 attempted_at INTEGER CHECK(attempted_at IS NULL OR attempted_at BETWEEN 0 AND 9007199254740991),
 source_fingerprint TEXT NOT NULL CHECK(length(source_fingerprint)=64 AND source_fingerprint NOT GLOB '*[^0-9a-f]*'),
 created_at INTEGER NOT NULL CHECK(created_at BETWEEN 0 AND 9007199254740991)
);
CREATE INDEX provider_google_grant_object ON provider_google_grant_imports(reference,legacy_key);
CREATE TRIGGER provider_google_grant_import_context BEFORE INSERT ON provider_google_grant_imports WHEN NOT EXISTS(SELECT 1 FROM provider_connection_imports i JOIN provider_connections c ON c.id=i.connection_id WHERE i.legacy_key=NEW.connection_legacy_key AND c.id=NEW.connection_id AND c.provider='google' AND c.enabled=1) BEGIN SELECT RAISE(ABORT,'Invalid Google grant import context'); END;
CREATE TRIGGER provider_google_grant_import_update BEFORE UPDATE ON provider_google_grant_imports BEGIN SELECT RAISE(ABORT,'Google grant import is immutable'); END;
CREATE TRIGGER provider_google_grant_import_delete BEFORE DELETE ON provider_google_grant_imports BEGIN SELECT RAISE(ABORT,'Google grant import is retained'); END;
`;
// Rebuild only the inbox parent table; preserve its existing quota counter and child receipts.
const providerIngressBounded = `DROP TRIGGER provider_sync_action_insert;\n`+
 providerIngressInbox.slice(0,providerIngressInbox.indexOf('CREATE INDEX provider_ingress_active'))
 .replace('CREATE TABLE provider_ingress_snapshots (','CREATE TABLE provider_ingress_snapshots_rebuilt (')
 .replace('created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,',"created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,\n sizing_mode TEXT NOT NULL DEFAULT 'exact' CHECK(sizing_mode IN ('exact','bounded')),")
 .replace('(digest IS NOT NULL AND size=declared_size)',"(digest IS NOT NULL AND size IS NOT NULL AND size BETWEEN 0 AND declared_size AND (sizing_mode='bounded' OR size=declared_size))")+
 `INSERT INTO provider_ingress_snapshots_rebuilt SELECT *, 'exact' FROM provider_ingress_snapshots;
DROP TABLE provider_ingress_snapshots;
ALTER TABLE provider_ingress_snapshots_rebuilt RENAME TO provider_ingress_snapshots;
`+
 providerIngressInbox.slice(providerIngressInbox.indexOf('CREATE INDEX provider_ingress_active'),providerIngressInbox.indexOf('CREATE TABLE provider_ingress_usage'))+
 providerIngressInbox.slice(providerIngressInbox.indexOf('CREATE TRIGGER provider_ingress_insert')).replace('declared_size,observed_at,namespace_id,created_at ON','declared_size,sizing_mode,observed_at,namespace_id,created_at ON')+
 providerAcceptedJobIndex+
 providerSyncActions.slice(providerSyncActions.indexOf('CREATE TRIGGER provider_sync_action_insert'),providerSyncActions.indexOf('CREATE TRIGGER provider_sync_action_identity'));
const providerGoogleUploads = `
CREATE TABLE provider_google_uploads (
 attempt_id TEXT PRIMARY KEY REFERENCES provider_delivery_attempts(id) ON DELETE RESTRICT,
 connection_id TEXT NOT NULL REFERENCES provider_connections(id) ON DELETE RESTRICT,
 connection_revision INTEGER NOT NULL CHECK(connection_revision>0),
 reference TEXT NOT NULL CHECK(length(reference) BETWEEN 1 AND 256 AND reference NOT GLOB '*[^A-Za-z0-9_-]*'),
 phase TEXT NOT NULL CHECK(phase IN ('reserved','initiating','ready','dispatched','unknown')),
 encrypted_session TEXT CHECK(encrypted_session IS NULL OR (length(encrypted_session) BETWEEN 1 AND 65536 AND encrypted_session NOT GLOB '*[^A-Za-z0-9_=-]*')),
 created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,
 CHECK((phase IN ('reserved','initiating') AND encrypted_session IS NULL) OR (phase IN ('ready','dispatched') AND encrypted_session IS NOT NULL) OR phase='unknown')
);
CREATE TRIGGER provider_google_upload_context BEFORE INSERT ON provider_google_uploads BEGIN
 SELECT CASE WHEN NEW.phase!='reserved' OR NEW.encrypted_session IS NOT NULL OR NOT EXISTS(
  SELECT 1 FROM provider_delivery_attempts a JOIN provider_source_bindings b ON b.document_id=a.document_id JOIN provider_connections c ON c.id=b.connection_id
  WHERE a.id=NEW.attempt_id AND a.state='writing' AND c.provider='google' AND c.enabled=1 AND c.id=NEW.connection_id
   AND c.revision=NEW.connection_revision AND a.connection_revision=c.revision AND b.reference=NEW.reference
   AND b.generation=a.binding_generation AND b.fingerprint=a.baseline AND b.confirmed_revision=a.base_revision
 ) THEN RAISE(ABORT,'Google upload context mismatch') END;
END;
CREATE TRIGGER provider_google_upload_identity BEFORE UPDATE OF attempt_id,connection_id,connection_revision,reference,created_at ON provider_google_uploads BEGIN
 SELECT RAISE(ABORT,'Google upload identity is immutable');
END;
CREATE TRIGGER provider_google_upload_capability BEFORE UPDATE OF encrypted_session ON provider_google_uploads
 WHEN OLD.encrypted_session IS NOT NULL OR OLD.phase!='initiating' OR NEW.phase!='ready' OR NEW.encrypted_session IS NULL BEGIN
 SELECT RAISE(ABORT,'Google upload capability is immutable');
END;
CREATE TRIGGER provider_google_upload_transition BEFORE UPDATE OF phase ON provider_google_uploads WHEN NEW.phase!=OLD.phase AND NOT (
 (OLD.phase='reserved' AND NEW.phase='initiating') OR (OLD.phase='initiating' AND NEW.phase IN ('ready','unknown')) OR
 (OLD.phase='ready' AND NEW.phase IN ('dispatched','unknown')) OR (OLD.phase='dispatched' AND NEW.phase='unknown')
) BEGIN SELECT RAISE(ABORT,'Invalid Google upload transition'); END;
CREATE TRIGGER provider_google_upload_delete BEFORE DELETE ON provider_google_uploads BEGIN
 SELECT RAISE(ABORT,'Google upload is retained');
END;
`;
const providerGoogleConnectStates = `
CREATE TABLE provider_google_connect_states (
 state_hash TEXT PRIMARY KEY CHECK(length(state_hash)=64 AND state_hash NOT GLOB '*[^a-f0-9]*'),
 user_id TEXT NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 session_hash TEXT NOT NULL CHECK(length(session_hash)=64 AND session_hash NOT GLOB '*[^a-f0-9]*'),
 connection_id TEXT NOT NULL REFERENCES provider_connections(id) ON DELETE RESTRICT,
 connection_revision INTEGER NOT NULL CHECK(connection_revision>0),
 encrypted_context TEXT NOT NULL CHECK(length(encrypted_context) BETWEEN 1 AND 262144 AND encrypted_context NOT GLOB '*[^A-Za-z0-9_=-]*'),
 phase TEXT NOT NULL CHECK(phase IN ('pending','claimed')),
 created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL CHECK(expires_at>created_at AND expires_at<=created_at+600000)
);
CREATE INDEX provider_google_connect_expiry ON provider_google_connect_states(expires_at,state_hash);
CREATE INDEX provider_google_connect_actor ON provider_google_connect_states(user_id,expires_at);
CREATE TRIGGER provider_google_connect_insert BEFORE INSERT ON provider_google_connect_states BEGIN
 SELECT CASE WHEN NEW.phase!='pending' OR NOT EXISTS(SELECT 1 FROM provider_connections c JOIN sessions s ON s.token_hash=NEW.session_hash JOIN users u ON u.id=s.user_id
 WHERE c.id=NEW.connection_id AND c.provider='google' AND c.enabled=1 AND c.revision=NEW.connection_revision
 AND s.user_id=NEW.user_id AND s.expires_at>=NEW.expires_at AND u.active=1 AND u.admin_role='giga' AND s.auth_version=u.auth_version
 ) THEN RAISE(ABORT,'Google connect context mismatch') END;
END;
CREATE TRIGGER provider_google_connect_identity BEFORE UPDATE OF state_hash,user_id,session_hash,connection_id,connection_revision,encrypted_context,created_at,expires_at ON provider_google_connect_states BEGIN
 SELECT RAISE(ABORT,'Google connect identity is immutable');
END;
CREATE TRIGGER provider_google_connect_transition BEFORE UPDATE OF phase ON provider_google_connect_states
 WHEN NEW.phase!=OLD.phase AND NOT (OLD.phase='pending' AND NEW.phase='claimed') BEGIN
 SELECT RAISE(ABORT,'Invalid Google connect transition');
END;
`;
const providerGoogleConnectResults = `
CREATE TABLE provider_google_connect_results (
 state_hash TEXT PRIMARY KEY REFERENCES provider_google_connect_states(state_hash) ON DELETE CASCADE,
 connection_id TEXT NOT NULL REFERENCES provider_connections(id) ON DELETE RESTRICT,
 previous_revision INTEGER NOT NULL CHECK(previous_revision>0),
 revision INTEGER NOT NULL CHECK(typeof(revision)='integer' AND revision=previous_revision+1 AND revision<=9007199254740991),
 account_id TEXT NOT NULL CHECK(length(account_id) BETWEEN 1 AND 256 AND account_id NOT GLOB '*[^A-Za-z0-9_-]*'),
 root_id TEXT NOT NULL CHECK(length(root_id) BETWEEN 1 AND 256 AND root_id NOT GLOB '*[^A-Za-z0-9_-]*'),
 completed_at INTEGER NOT NULL
);
CREATE TRIGGER provider_google_connect_result_context BEFORE INSERT ON provider_google_connect_results BEGIN
 SELECT CASE WHEN NOT EXISTS(SELECT 1 FROM provider_google_connect_states s JOIN provider_connections c ON c.id=s.connection_id
 WHERE s.state_hash=NEW.state_hash AND s.phase='claimed' AND s.connection_id=NEW.connection_id AND s.connection_revision=NEW.previous_revision
 AND c.provider='google' AND c.enabled=1 AND c.revision=NEW.revision AND NEW.completed_at>=s.created_at AND NEW.completed_at<s.expires_at
 ) THEN RAISE(ABORT,'Google connect result mismatch') END;
END;
CREATE TRIGGER provider_google_connect_result_immutable BEFORE UPDATE ON provider_google_connect_results BEGIN
 SELECT RAISE(ABORT,'Google connect result is immutable');
END;
`;
const providerGoogleNativeCommands = `
CREATE TABLE provider_google_native_usage (
 id INTEGER PRIMARY KEY CHECK(id=1),reserved_bytes INTEGER NOT NULL DEFAULT 0 CHECK(reserved_bytes BETWEEN 0 AND 134217728),
 active_records INTEGER NOT NULL DEFAULT 0 CHECK(active_records BETWEEN 0 AND 4096)
);
INSERT INTO provider_google_native_usage(id) VALUES(1);
CREATE TABLE provider_google_native_commands (
 attempt_id TEXT PRIMARY KEY REFERENCES provider_delivery_attempts(id) ON DELETE RESTRICT,
 connection_id TEXT NOT NULL REFERENCES provider_connections(id) ON DELETE RESTRICT,connection_revision INTEGER NOT NULL CHECK(connection_revision>0),
 reference TEXT NOT NULL CHECK(length(reference) BETWEEN 1 AND 256 AND reference NOT GLOB '*[^A-Za-z0-9_-]*'),
 kind TEXT NOT NULL CHECK(kind IN ('document','presentation')),command_version INTEGER NOT NULL CHECK(command_version=1),
 request_digest TEXT NOT NULL CHECK(length(request_digest)=64 AND request_digest NOT GLOB '*[^a-f0-9]*'),request_count INTEGER NOT NULL CHECK(request_count BETWEEN 1 AND 1000),
 encrypted_command TEXT CHECK(encrypted_command IS NULL OR (length(encrypted_command) BETWEEN 1 AND 2097152 AND encrypted_command NOT GLOB '*[^A-Za-z0-9_=-]*')),
 command_bytes INTEGER NOT NULL CHECK(command_bytes>=0 AND ((encrypted_command IS NULL AND command_bytes=0) OR (encrypted_command IS NOT NULL AND command_bytes=length(encrypted_command)))),
 phase TEXT NOT NULL CHECK(phase IN ('reserved','dispatched','unknown','acknowledged','rejected')),
 execution_nonce TEXT CHECK(execution_nonce IS NULL OR (length(execution_nonce)=36 AND execution_nonce NOT GLOB '*[^a-f0-9-]*')),
 encrypted_ack TEXT CHECK(encrypted_ack IS NULL OR (length(encrypted_ack) BETWEEN 1 AND 32768 AND encrypted_ack NOT GLOB '*[^A-Za-z0-9_=-]*')),
 reject_code TEXT CHECK(reject_code IS NULL OR (length(reject_code) BETWEEN 1 AND 64 AND reject_code NOT GLOB '*[^A-Z0-9_]*')),
 created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL CHECK(updated_at>=created_at),
 CHECK((phase='acknowledged')=(encrypted_ack IS NOT NULL)),CHECK((phase='rejected')=(reject_code IS NOT NULL)),
 CHECK(phase IN ('reserved','rejected') OR execution_nonce IS NOT NULL),CHECK(phase!='reserved' OR execution_nonce IS NULL),
 CHECK(encrypted_command IS NOT NULL OR phase IN ('acknowledged','rejected'))
);
CREATE TRIGGER provider_native_insert BEFORE INSERT ON provider_google_native_commands BEGIN
 SELECT CASE WHEN NEW.phase!='reserved' OR NEW.encrypted_command IS NULL OR NEW.execution_nonce IS NOT NULL OR NOT EXISTS(
  SELECT 1 FROM provider_delivery_attempts a JOIN provider_source_bindings b ON b.document_id=a.document_id JOIN provider_connections c ON c.id=b.connection_id JOIN documents d ON d.id=a.document_id
  WHERE a.id=NEW.attempt_id AND a.state='writing' AND c.provider='google' AND c.enabled=1 AND c.id=NEW.connection_id AND c.revision=NEW.connection_revision AND a.connection_revision=c.revision
   AND b.reference=NEW.reference AND b.fingerprint=a.baseline AND b.confirmed_revision=a.base_revision AND b.generation=a.binding_generation
   AND json_extract(CASE WHEN json_valid(a.baseline) THEN a.baseline ELSE '[]' END,'$[0]')='google-native-v1'
   AND ((NEW.kind='document' AND d.format='docx') OR (NEW.kind='presentation' AND d.format='pptx'))
 ) THEN RAISE(ABORT,'Native command context mismatch') END;
 SELECT CASE WHEN (SELECT reserved_bytes FROM provider_google_native_usage WHERE id=1)+NEW.command_bytes>134217728 OR (SELECT active_records FROM provider_google_native_usage WHERE id=1)>=4096 THEN RAISE(ABORT,'Native command quota') END;
END;
CREATE TRIGGER provider_native_reserve AFTER INSERT ON provider_google_native_commands BEGIN
 UPDATE provider_google_native_usage SET reserved_bytes=reserved_bytes+NEW.command_bytes,active_records=active_records+1 WHERE id=1;
END;
CREATE TRIGGER provider_native_identity BEFORE UPDATE OF attempt_id,connection_id,connection_revision,reference,kind,command_version,request_digest,request_count,created_at ON provider_google_native_commands BEGIN
 SELECT RAISE(ABORT,'Native command identity is immutable');
END;
CREATE TRIGGER provider_native_payload BEFORE UPDATE OF encrypted_command,command_bytes ON provider_google_native_commands
 WHEN OLD.encrypted_command IS NULL OR NEW.encrypted_command IS NOT NULL OR NEW.command_bytes!=0 OR NEW.phase!=OLD.phase OR NOT (
  OLD.phase='rejected' OR (OLD.phase='acknowledged' AND EXISTS(SELECT 1 FROM provider_delivery_attempts a WHERE a.id=OLD.attempt_id AND a.state IN ('confirmed','retired')))
 ) BEGIN SELECT RAISE(ABORT,'Native command payload is immutable'); END;
CREATE TRIGGER provider_native_release AFTER UPDATE OF encrypted_command ON provider_google_native_commands WHEN OLD.encrypted_command IS NOT NULL AND NEW.encrypted_command IS NULL BEGIN
 UPDATE provider_google_native_usage SET reserved_bytes=reserved_bytes-OLD.command_bytes,active_records=active_records-1 WHERE id=1;
END;
CREATE TRIGGER provider_native_execution BEFORE UPDATE OF execution_nonce ON provider_google_native_commands
 WHEN OLD.execution_nonce IS NOT NULL OR OLD.phase!='reserved' OR NEW.phase!='dispatched' OR NEW.execution_nonce IS NULL BEGIN SELECT RAISE(ABORT,'Native execution is immutable'); END;
CREATE TRIGGER provider_native_ack BEFORE UPDATE OF encrypted_ack ON provider_google_native_commands
 WHEN OLD.encrypted_ack IS NOT NULL OR NEW.encrypted_ack IS NULL OR OLD.phase NOT IN ('dispatched','unknown') OR NEW.phase!='acknowledged' BEGIN SELECT RAISE(ABORT,'Native acknowledgement is immutable'); END;
CREATE TRIGGER provider_native_reject BEFORE UPDATE OF reject_code ON provider_google_native_commands
 WHEN OLD.reject_code IS NOT NULL OR NEW.reject_code IS NULL OR OLD.phase NOT IN ('reserved','dispatched','unknown') OR NEW.phase!='rejected' BEGIN SELECT RAISE(ABORT,'Native rejection is immutable'); END;
CREATE TRIGGER provider_native_transition BEFORE UPDATE OF phase ON provider_google_native_commands WHEN NEW.phase!=OLD.phase AND NOT (
 (OLD.phase='reserved' AND NEW.phase IN ('dispatched','rejected')) OR (OLD.phase='dispatched' AND NEW.phase IN ('unknown','acknowledged','rejected')) OR (OLD.phase='unknown' AND NEW.phase IN ('acknowledged','rejected'))
) BEGIN SELECT RAISE(ABORT,'Invalid native command transition'); END;
CREATE TRIGGER provider_native_delete BEFORE DELETE ON provider_google_native_commands BEGIN SELECT RAISE(ABORT,'Native command is retained'); END;
`;
const providerGoogleDiscovery = `
CREATE TABLE provider_google_discovery_jobs (
 job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE CASCADE,
 actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 connection_id TEXT NOT NULL REFERENCES provider_connections(id) ON DELETE RESTRICT,
 connection_revision INTEGER NOT NULL CHECK(connection_revision>0),
 folder_id TEXT CHECK(folder_id IS NULL OR (length(folder_id) BETWEEN 1 AND 256 AND folder_id NOT GLOB '*[^A-Za-z0-9_-]*')),
 previous_job_id TEXT,encrypted_page TEXT CHECK(encrypted_page IS NULL OR length(encrypted_page) BETWEEN 1 AND 2097152),
 created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL CHECK(expires_at>created_at AND expires_at<=created_at+1800000)
);
CREATE INDEX provider_google_discovery_expiry ON provider_google_discovery_jobs(expires_at);
CREATE TRIGGER provider_discovery_identity BEFORE UPDATE OF job_id,actor_id,connection_id,connection_revision,folder_id,previous_job_id,created_at,expires_at ON provider_google_discovery_jobs BEGIN
 SELECT RAISE(ABORT,'Discovery context is immutable'); END;
CREATE TRIGGER provider_discovery_page_once BEFORE UPDATE OF encrypted_page ON provider_google_discovery_jobs WHEN OLD.encrypted_page IS NOT NULL OR NEW.encrypted_page IS NULL BEGIN
 SELECT RAISE(ABORT,'Discovery result is immutable'); END;
`;
const providerGoogleImports = `
CREATE TABLE provider_google_imports (
 job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE RESTRICT,actor_id TEXT NOT NULL,
 connection_id TEXT NOT NULL REFERENCES provider_connections(id) ON DELETE RESTRICT,connection_revision INTEGER NOT NULL CHECK(connection_revision>0),
 reference TEXT NOT NULL CHECK(length(reference) BETWEEN 1 AND 256 AND reference NOT GLOB '*[^A-Za-z0-9_-]*'),
 parent_id TEXT,group_id TEXT NOT NULL,title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 200),format TEXT NOT NULL,
 expected_fingerprint TEXT NOT NULL CHECK(length(expected_fingerprint) BETWEEN 1 AND 1024),document_id TEXT NOT NULL UNIQUE,
 namespace_id TEXT NOT NULL UNIQUE,state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','receiving','staged','committed','failed')),
 reserved_bytes INTEGER NOT NULL DEFAULT 0 CHECK(reserved_bytes BETWEEN 0 AND 4294967296),
 digest TEXT CHECK(digest IS NULL OR (length(digest)=64 AND digest NOT GLOB '*[^a-f0-9]*')),size INTEGER CHECK(size IS NULL OR size BETWEEN 0 AND 4294967296),
 observed_at INTEGER,cleanup_job_id TEXT REFERENCES jobs(id) ON DELETE RESTRICT,error_code TEXT,
 created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,
 CHECK((digest IS NULL)=(size IS NULL)),CHECK(state NOT IN ('staged','committed') OR digest IS NOT NULL)
);
CREATE UNIQUE INDEX provider_import_active_source ON provider_google_imports(connection_id,reference) WHERE state IN ('queued','receiving','staged');
CREATE TRIGGER provider_import_identity BEFORE UPDATE OF job_id,actor_id,connection_id,connection_revision,reference,parent_id,group_id,title,format,expected_fingerprint,document_id,namespace_id,created_at ON provider_google_imports BEGIN
 SELECT RAISE(ABORT,'Import context is immutable'); END;
CREATE TRIGGER provider_import_quota_insert BEFORE INSERT ON provider_google_imports BEGIN
 SELECT CASE WHEN (SELECT COUNT(*) FROM provider_google_imports)>=100000 THEN RAISE(ABORT,'Import record quota') END;
END;
CREATE TRIGGER provider_import_quota_update BEFORE UPDATE OF reserved_bytes ON provider_google_imports BEGIN
 SELECT CASE WHEN (SELECT COALESCE(SUM(reserved_bytes),0) FROM provider_google_imports WHERE job_id!=NEW.job_id)+NEW.reserved_bytes>17179869184 THEN RAISE(ABORT,'Import byte quota') END;
END;
CREATE TRIGGER provider_import_committed BEFORE UPDATE ON provider_google_imports WHEN OLD.state='committed' AND (NEW.state!=OLD.state OR NEW.digest!=OLD.digest OR NEW.size!=OLD.size OR NEW.observed_at!=OLD.observed_at) BEGIN
 SELECT RAISE(ABORT,'Imported source is immutable'); END;
`;
const providerGoogleTrash = `
CREATE TABLE provider_google_trash (
 job_id TEXT PRIMARY KEY REFERENCES jobs(id) ON DELETE RESTRICT,request_id TEXT NOT NULL,actor_id TEXT NOT NULL,
 document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE RESTRICT,
 connection_id TEXT NOT NULL REFERENCES provider_connections(id) ON DELETE RESTRICT,connection_revision INTEGER NOT NULL CHECK(connection_revision>0),
 binding_generation INTEGER NOT NULL CHECK(binding_generation>0),reference TEXT NOT NULL,baseline TEXT NOT NULL,
 base_revision INTEGER NOT NULL CHECK(base_revision>0),target_trashed INTEGER NOT NULL CHECK(target_trashed IN (0,1)),
 state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','dispatched','unknown','acknowledged','confirmed','failed')),
 confirmed_trashed INTEGER CHECK(confirmed_trashed IN (0,1)),confirmed_fingerprint TEXT,error_code TEXT,
 watch_sequence INTEGER NOT NULL DEFAULT 0 CHECK(watch_sequence>=0),next_check_at INTEGER NOT NULL DEFAULT 0,external_restored_at INTEGER,
 created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,
 UNIQUE(actor_id,request_id),CHECK((state='confirmed')=(confirmed_trashed IS NOT NULL)),CHECK((confirmed_trashed IS NULL)=(confirmed_fingerprint IS NULL)),
 FOREIGN KEY(document_id,base_revision) REFERENCES document_versions(document_id,revision) ON DELETE RESTRICT
);
CREATE UNIQUE INDEX provider_google_trash_pending ON provider_google_trash(document_id) WHERE state NOT IN ('confirmed','failed');
CREATE UNIQUE INDEX provider_google_trash_pending_reference ON provider_google_trash(reference) WHERE state NOT IN ('confirmed','failed');
CREATE INDEX provider_google_trash_document ON provider_google_trash(document_id);
CREATE INDEX provider_google_trash_recent ON provider_google_trash(created_at DESC,job_id DESC);
CREATE INDEX provider_google_trash_watch ON provider_google_trash(state,confirmed_trashed,next_check_at);
CREATE TRIGGER provider_trash_identity BEFORE UPDATE OF job_id,request_id,actor_id,document_id,connection_id,connection_revision,binding_generation,reference,baseline,base_revision,target_trashed,created_at ON provider_google_trash BEGIN SELECT RAISE(ABORT,'Trash context is immutable'); END;
CREATE TRIGGER provider_trash_transition BEFORE UPDATE OF state ON provider_google_trash WHEN NEW.state!=OLD.state AND NOT (
 (OLD.state='queued' AND NEW.state IN ('dispatched','confirmed','failed')) OR
 (OLD.state='dispatched' AND NEW.state IN ('unknown','acknowledged','confirmed','failed')) OR
 (OLD.state='unknown' AND NEW.state IN ('acknowledged','confirmed')) OR
 (OLD.state='acknowledged' AND NEW.state IN ('unknown','confirmed'))
) BEGIN SELECT RAISE(ABORT,'Invalid trash transition'); END;
CREATE TRIGGER provider_trash_quota BEFORE INSERT ON provider_google_trash WHEN (SELECT COUNT(*) FROM provider_google_trash)>=100000 BEGIN SELECT RAISE(ABORT,'Trash record quota'); END;
CREATE TRIGGER provider_trash_confirmed BEFORE UPDATE OF confirmed_trashed,confirmed_fingerprint ON provider_google_trash WHEN OLD.state='confirmed' BEGIN SELECT RAISE(ABORT,'Trash observation is immutable'); END;
`;
const providerGoogleAccess = `
CREATE TABLE provider_google_identities (
 user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE RESTRICT,subject TEXT NOT NULL,email TEXT NOT NULL,
 active INTEGER NOT NULL DEFAULT 1 CHECK(active IN (0,1)),revision INTEGER NOT NULL DEFAULT 1,verified_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX provider_google_identity_subject ON provider_google_identities(subject) WHERE active=1;
CREATE UNIQUE INDEX provider_google_identity_email ON provider_google_identities(email) WHERE active=1;
CREATE TABLE provider_google_identity_states (
 state_hash TEXT PRIMARY KEY,user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,session_hash TEXT NOT NULL,
 connection_id TEXT NOT NULL REFERENCES provider_connections(id) ON DELETE RESTRICT,connection_revision INTEGER NOT NULL,
 encrypted_context TEXT NOT NULL,phase TEXT NOT NULL CHECK(phase IN ('pending','claimed','completed')),
 created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,completed_at INTEGER
);
CREATE TABLE provider_google_object_metadata (
 reference TEXT PRIMARY KEY,connection_id TEXT NOT NULL,connection_revision INTEGER NOT NULL,kind TEXT NOT NULL,
 title TEXT NOT NULL DEFAULT '',mime_type TEXT NOT NULL,version TEXT NOT NULL,parents TEXT NOT NULL,checked_at INTEGER NOT NULL
);
CREATE TABLE provider_google_grants (
 reference TEXT NOT NULL,recipient TEXT NOT NULL,connection_id TEXT NOT NULL REFERENCES provider_connections(id) ON DELETE RESTRICT,
 connection_revision INTEGER NOT NULL,desired_role TEXT NOT NULL DEFAULT '' CHECK(desired_role IN ('','reader','writer')),
 applied_role TEXT NOT NULL DEFAULT '' CHECK(applied_role IN ('','reader','writer','owner')),permission_id TEXT,
 state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','unknown','synced','failed')),
 pending_action TEXT CHECK(pending_action IN ('create','update','delete')),pending_role TEXT,pending_previous TEXT,acknowledged INTEGER NOT NULL DEFAULT 0 CHECK(acknowledged IN (0,1)),
 error_code TEXT,checked_at INTEGER NOT NULL DEFAULT 0,job_id TEXT REFERENCES jobs(id),PRIMARY KEY(reference,recipient)
);
CREATE INDEX provider_google_grant_pending ON provider_google_grants(state,checked_at);
CREATE TABLE provider_google_export_rules (
 reference TEXT PRIMARY KEY,connection_id TEXT NOT NULL REFERENCES provider_connections(id),connection_revision INTEGER NOT NULL,
 desired INTEGER NOT NULL CHECK(desired IN (0,1)),applied INTEGER CHECK(applied IN (0,1)),original TEXT,pending_target TEXT,acknowledged INTEGER NOT NULL DEFAULT 0 CHECK(acknowledged IN (0,1)),state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','unknown','synced','failed')),error_code TEXT,checked_at INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE provider_google_acl_scan(id INTEGER PRIMARY KEY CHECK(id=1),epoch TEXT NOT NULL DEFAULT '',cursor TEXT NOT NULL DEFAULT '',next_scan_at INTEGER NOT NULL DEFAULT 0);
INSERT INTO provider_google_acl_scan(id) VALUES(1);
CREATE TRIGGER provider_google_identity_state_cap BEFORE INSERT ON provider_google_identity_states
WHEN (SELECT COUNT(*) FROM provider_google_identity_states)>=256 BEGIN SELECT RAISE(ABORT,'identity state limit'); END;
CREATE TRIGGER provider_google_grant_cap BEFORE INSERT ON provider_google_grants
WHEN (SELECT COUNT(*) FROM provider_google_grants)>=1000000 BEGIN SELECT RAISE(ABORT,'grant limit'); END;

`;
const providerGoogleLifecycle = `
CREATE TABLE provider_google_trash_aliases (
 job_id TEXT NOT NULL REFERENCES provider_google_trash(job_id),document_id TEXT NOT NULL REFERENCES documents(id),
 connection_id TEXT NOT NULL REFERENCES provider_connections(id),connection_revision INTEGER NOT NULL,
 baseline TEXT NOT NULL,base_revision INTEGER NOT NULL,was_trashed INTEGER NOT NULL CHECK(was_trashed IN (0,1)),
 PRIMARY KEY(job_id,document_id)
);
INSERT INTO provider_google_trash_aliases(job_id,document_id,connection_id,connection_revision,baseline,base_revision,was_trashed)
 SELECT job_id,document_id,connection_id,connection_revision,baseline,base_revision,0 FROM provider_google_trash;
CREATE TABLE provider_google_original_sessions (
 id TEXT PRIMARY KEY,request_id TEXT NOT NULL,user_id TEXT NOT NULL REFERENCES users(id),session_hash TEXT NOT NULL,
 document_id TEXT NOT NULL REFERENCES documents(id),base_revision INTEGER NOT NULL,opened_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,closed_at INTEGER,
 UNIQUE(user_id,request_id)
);
CREATE INDEX provider_google_original_sessions_active ON provider_google_original_sessions(document_id,expires_at);
CREATE TABLE provider_google_folders (
 resource_id TEXT PRIMARY KEY REFERENCES resources(id),connection_id TEXT NOT NULL REFERENCES provider_connections(id),
 reference TEXT NOT NULL,title TEXT NOT NULL,created_at INTEGER NOT NULL,UNIQUE(connection_id,reference)
);
CREATE TABLE provider_google_operations (
 job_id TEXT PRIMARY KEY REFERENCES jobs(id),request_id TEXT NOT NULL,actor_id TEXT NOT NULL REFERENCES users(id),
 action TEXT NOT NULL CHECK(action IN ('create','move')),connection_id TEXT NOT NULL REFERENCES provider_connections(id),connection_revision INTEGER NOT NULL,
 document_id TEXT REFERENCES documents(id),reference TEXT,kind TEXT NOT NULL CHECK(kind IN ('document','spreadsheet','presentation','folder','binary')),
 title TEXT NOT NULL,parent_id TEXT REFERENCES resources(id),group_id TEXT NOT NULL REFERENCES groups(id),
 expected_parent_id TEXT,baseline TEXT,base_revision INTEGER,destination_reference TEXT,
 state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','dispatched','unknown','remote_ready','importing','confirmed','failed')),
 discovery_job_id TEXT REFERENCES jobs(id),import_job_id TEXT REFERENCES jobs(id),local_id TEXT,
 error_code TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,UNIQUE(actor_id,request_id)
);
CREATE TRIGGER provider_google_operation_context BEFORE UPDATE OF request_id,actor_id,action,connection_id,connection_revision,document_id,kind,title,parent_id,group_id,expected_parent_id,baseline,base_revision,destination_reference,created_at ON provider_google_operations
BEGIN SELECT RAISE(ABORT,'Google operation context is immutable'); END;
CREATE TRIGGER provider_google_operation_reference BEFORE UPDATE OF reference ON provider_google_operations WHEN OLD.reference IS NOT NULL AND NEW.reference IS NOT OLD.reference
BEGIN SELECT RAISE(ABORT,'Google original identity is immutable'); END;
CREATE TRIGGER provider_google_operation_phase BEFORE UPDATE OF state ON provider_google_operations WHEN NOT(
 OLD.state=NEW.state OR OLD.state='queued' AND NEW.state IN ('dispatched','failed') OR
 OLD.state='dispatched' AND NEW.state IN ('unknown','remote_ready','failed') OR OLD.state='unknown' AND NEW.state='remote_ready' OR
 OLD.state='remote_ready' AND NEW.state IN ('importing','confirmed'))
BEGIN SELECT RAISE(ABORT,'Google operation cannot regress'); END;
CREATE UNIQUE INDEX provider_google_move_pending ON provider_google_operations(document_id) WHERE action='move' AND state NOT IN ('confirmed','failed');
CREATE INDEX provider_google_operations_recent ON provider_google_operations(actor_id,created_at);
CREATE TRIGGER provider_google_operations_cap BEFORE INSERT ON provider_google_operations WHEN (SELECT COUNT(*) FROM provider_google_operations)>=100000
BEGIN SELECT RAISE(ABORT,'Google operation limit'); END;
`;
/** Parent-table rebuilds run atomically with FK actions suspended, checked before commit, then enforced again. */
export const migrationForeignKeyRebuilds:readonly number[]=[23,31,38];
const googleRegistrationMigration=`
CREATE TABLE google_registration_attempts (
 state_hash TEXT PRIMARY KEY,browser_hash TEXT NOT NULL,encrypted_context TEXT NOT NULL,
 phase TEXT NOT NULL CHECK(phase IN ('pending','claimed','completed','failed')),
 created_at INTEGER NOT NULL,expires_at INTEGER NOT NULL,
 user_id TEXT REFERENCES users(id),session_hash TEXT,encrypted_session TEXT
);
CREATE INDEX google_registration_expiry ON google_registration_attempts(expires_at);
`;
const localDashboardMigration=`
CREATE TABLE dashboard_local_file(id INTEGER PRIMARY KEY CHECK(id=1),document_id TEXT NOT NULL UNIQUE REFERENCES documents(id),previous_document_id TEXT REFERENCES documents(id));
CREATE TRIGGER dashboard_local_no_trash BEFORE UPDATE OF trashed,parent_id ON resources WHEN OLD.id IN(SELECT document_id FROM dashboard_local_file) AND (NEW.trashed!=0 OR NEW.parent_id IS NOT NULL)
BEGIN SELECT RAISE(ABORT,'DASHBOARD_PROTECTED'); END;
CREATE TRIGGER dashboard_local_no_delete BEFORE DELETE ON resources WHEN OLD.id IN(SELECT document_id FROM dashboard_local_file)
BEGIN SELECT RAISE(ABORT,'DASHBOARD_PROTECTED'); END;
CREATE TRIGGER dashboard_local_document_no_delete BEFORE DELETE ON documents WHEN OLD.id IN(SELECT document_id FROM dashboard_local_file)
BEGIN SELECT RAISE(ABORT,'DASHBOARD_PROTECTED'); END;
CREATE TRIGGER dashboard_local_no_rename BEFORE UPDATE OF title,format ON documents WHEN OLD.id IN(SELECT document_id FROM dashboard_local_file) AND (NEW.title!='Dashboard.md' OR NEW.format!='md')
BEGIN SELECT RAISE(ABORT,'DASHBOARD_PROTECTED'); END;
CREATE TRIGGER dashboard_local_binding BEFORE UPDATE OF document_id ON dashboard_document WHEN NEW.document_id NOT IN(SELECT document_id FROM dashboard_local_file) AND EXISTS(SELECT 1 FROM dashboard_local_file)
BEGIN SELECT RAISE(ABORT,'DASHBOARD_PROTECTED'); END;
`;
const rcloneDriveMigration=`
CREATE TABLE rclone_drive_mounts (
 connection_id TEXT PRIMARY KEY REFERENCES provider_connections(id),
 binary_path TEXT NOT NULL,config_path TEXT NOT NULL,mount_path TEXT NOT NULL UNIQUE,staging_path TEXT NOT NULL,
 next_scan_at INTEGER NOT NULL DEFAULT 0,scanned_at INTEGER NOT NULL DEFAULT 0,error_code TEXT
);
CREATE TABLE rclone_drive_entries (
 connection_id TEXT NOT NULL REFERENCES rclone_drive_mounts(connection_id),reference TEXT NOT NULL,
 path TEXT NOT NULL,metadata TEXT NOT NULL,seen_at INTEGER NOT NULL,
 PRIMARY KEY(connection_id,reference),UNIQUE(connection_id,path)
);
CREATE TABLE rclone_drive_exports (
 document_id TEXT PRIMARY KEY REFERENCES documents(id),path TEXT NOT NULL,digest TEXT NOT NULL,size INTEGER NOT NULL
);
`;
const rcloneFolderJournalMigration=`
CREATE TABLE rclone_drive_folder_exports(resource_id TEXT PRIMARY KEY REFERENCES resources(id) ON DELETE CASCADE,connection_id TEXT NOT NULL REFERENCES rclone_drive_mounts(connection_id),path TEXT NOT NULL,UNIQUE(connection_id,path));
CREATE TRIGGER rclone_export_document_cleanup BEFORE DELETE ON documents BEGIN DELETE FROM rclone_drive_exports WHERE document_id=OLD.id; END;
`;
/** Explicit verified native -> binary cutover; original Google objects remain untouched. */
const rcloneNativeMigration=`
CREATE TABLE rclone_native_queue (
 document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE RESTRICT,
 requested_at INTEGER NOT NULL,next_attempt_at INTEGER NOT NULL DEFAULT 0,error_code TEXT
);
CREATE TABLE rclone_native_migrations (
 document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE RESTRICT,
 connection_id TEXT NOT NULL REFERENCES provider_connections(id),
 original_reference TEXT NOT NULL,original_fingerprint TEXT NOT NULL,
 base_revision INTEGER NOT NULL,digest TEXT NOT NULL,size INTEGER NOT NULL,
 path TEXT NOT NULL,destination_reference TEXT,destination_fingerprint TEXT,committed_at INTEGER,
 UNIQUE(connection_id,original_reference),UNIQUE(connection_id,path),
 FOREIGN KEY(document_id,base_revision) REFERENCES document_versions(document_id,revision),
 CHECK((committed_at IS NULL)=(destination_reference IS NULL)),
 CHECK((committed_at IS NULL)=(destination_fingerprint IS NULL))
);
CREATE TRIGGER rclone_native_context BEFORE UPDATE OF document_id,connection_id,original_reference,original_fingerprint,base_revision,digest,size,path ON rclone_native_migrations
BEGIN SELECT RAISE(ABORT,'Native migration context is immutable'); END;
CREATE TRIGGER rclone_native_receipt BEFORE UPDATE ON rclone_native_migrations WHEN OLD.committed_at IS NOT NULL
BEGIN SELECT RAISE(ABORT,'Native migration receipt is immutable'); END;
CREATE TRIGGER rclone_native_no_delete BEFORE DELETE ON rclone_native_migrations
BEGIN SELECT RAISE(ABORT,'Native migration receipt is permanent'); END;
DROP TRIGGER provider_source_identity;
CREATE TRIGGER provider_source_identity BEFORE UPDATE OF document_id,connection_id,kind,reference,generation,created_at ON provider_source_bindings WHEN NOT(
 NEW.document_id=OLD.document_id AND NEW.connection_id=OLD.connection_id AND NEW.kind=OLD.kind AND NEW.generation=OLD.generation AND NEW.created_at=OLD.created_at
 AND EXISTS(SELECT 1 FROM rclone_native_migrations m WHERE m.document_id=OLD.document_id AND m.connection_id=OLD.connection_id
 AND m.original_reference=OLD.reference AND m.original_fingerprint=OLD.fingerprint AND m.destination_reference=NEW.reference
 AND m.destination_fingerprint=NEW.fingerprint AND m.committed_at IS NOT NULL AND m.base_revision=OLD.confirmed_revision AND NEW.confirmed_revision=OLD.confirmed_revision))
BEGIN SELECT RAISE(ABORT,'Provider source identity is immutable'); END;
`;
const rcloneOriginalsMigration=`
CREATE INDEX document_versions_digest ON document_versions(digest);
CREATE TABLE rclone_discarded_payloads(digest TEXT PRIMARY KEY,size INTEGER NOT NULL,reason TEXT NOT NULL CHECK(reason='local-office-history'),discarded_at INTEGER NOT NULL);
`;
const rcloneOriginalReceiptsMigration=`
CREATE TABLE rclone_remote_payloads(digest TEXT PRIMARY KEY,size INTEGER NOT NULL,connection_id TEXT NOT NULL REFERENCES provider_connections(id),reference TEXT NOT NULL,fingerprint TEXT NOT NULL,evicted_at INTEGER NOT NULL);
ALTER TABLE app_state ADD COLUMN direct_originals_enabled INTEGER NOT NULL DEFAULT 0 CHECK(direct_originals_enabled IN (0,1));
CREATE TRIGGER direct_originals_history BEFORE UPDATE OF history_enabled,direct_originals_enabled ON app_state WHEN NEW.direct_originals_enabled=1 AND NEW.history_enabled=1 BEGIN SELECT RAISE(ABORT,'LOCAL_HISTORY_REQUIRES_LOCAL_STORAGE'); END;
`;
const rcloneExternalPayloadsMigration=`
CREATE TABLE rclone_external_payloads(digest TEXT PRIMARY KEY,size INTEGER NOT NULL,md5 TEXT NOT NULL,source_connection_id TEXT NOT NULL REFERENCES provider_connections(id),reference TEXT NOT NULL,access_connection_id TEXT NOT NULL REFERENCES provider_connections(id),parent_id TEXT,verified_at INTEGER NOT NULL);
`;
const onboardingProcessMigration = `
CREATE TABLE onboarding_process (
  topic TEXT PRIMARY KEY CHECK(topic IN ('document','denied','permissions','trash')),
  ru TEXT NOT NULL,
  en TEXT NOT NULL,
  link TEXT NOT NULL
);
`;
const terminalThemeMigration = `
CREATE TABLE user_preferences_with_terminal (
  user_id TEXT PRIMARY KEY REFERENCES users(id),
  language TEXT NOT NULL DEFAULT 'auto' CHECK(language IN ('auto','ru','en')),
  theme TEXT NOT NULL DEFAULT 'auto' CHECK(theme IN ('auto','light','dark','terminal')),
  animations INTEGER NOT NULL DEFAULT 0 CHECK(animations IN (0,1)),
  avatar TEXT,
  revision INTEGER NOT NULL DEFAULT 0
);
INSERT INTO user_preferences_with_terminal(user_id,language,theme,animations,avatar,revision)
  SELECT user_id,language,theme,animations,avatar,revision FROM user_preferences;
DROP TABLE user_preferences;
ALTER TABLE user_preferences_with_terminal RENAME TO user_preferences;
`;
// Historical migration 67. Keep its exact SQL and slot for existing installations.
const legacyServiceTable=`
CREATE TABLE service_plugins (
 id TEXT PRIMARY KEY,source TEXT NOT NULL,manifest TEXT NOT NULL,
 encrypted_config TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
 revision INTEGER NOT NULL DEFAULT 0,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL,
 last_run_at INTEGER,last_duration_ms INTEGER,last_error TEXT,
 created_by TEXT NOT NULL REFERENCES users(id)
);
`;

export const migrations = [core + epochTriggers, authInvalidation, authSettings, jobs, documents, workerSlots, uploads, pdfLayers, saveJournal, officeSessions, officeIngress, officeCleanup, officeRecovery, officePrepared, officePreparedBindings, officeSaveIntents, officeOpenings, officeHandoff, documentVisits, versionHistory, historyPreviews, historyRestores, legacyHistory, historyImports, historyCatalogue, providerConnections, providerSourceRequests, providerDeliveryAttempts, providerDeliveryRecoveryIndex, providerDeliveryRequestJob, providerVersionOrigins, providerIngressInbox, providerIngressScheduling, providerSyncActions, providerAcceptedJobIndex, providerOAuthRefreshes, providerGoogleGrantImports, providerIngressBounded, providerGoogleUploads, providerGoogleConnectStates, providerGoogleConnectResults, providerGoogleNativeCommands, providerGoogleDiscovery, providerGoogleImports, providerGoogleTrash, providerGoogleAccess, providerGoogleLifecycle, administrationMigration, contentParityMigration, presenceMigration, invitationPermissionsMigration, googleStorageMigration, googleStorageExportsMigration, textWorkspaceMigration, resourcePurgeCleanupMigration, backupMigration, googleFolderTrashMigration, googleReconciliationMigration, markdownEditorMigration, googleMarkdownRepairMigration, googleIngressPriorityMigration, googleWatchMigration, googleRegistrationMigration, monitoringMigration, localDashboardMigration, passwordResetMigration, legacyServiceTable, userPurgeMigration, rcloneDriveMigration, rcloneFolderJournalMigration, rcloneNativeMigration, rcloneOriginalsMigration, rcloneOriginalReceiptsMigration, rcloneExternalPayloadsMigration, yourspaceLoginMigration, onboardingProcessMigration, terminalThemeMigration, retireLocalAuthMigration, yourspaceProvisioningMigration, rcloneCutoverMigration, jobClaimIndexesMigration, providerOperationTimelineSchema(), apiKeySchema(), sessionDeviceMigration, productTourMigration, sessionPolicyMigration] as const;
export const applicationId = 0x5957494b; // YWIK; legacy Django uses no marker.
