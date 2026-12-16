ALTER TABLE directory_state ADD COLUMN default_policy jsonb NOT NULL DEFAULT '{"owner":{"read":true,"write":true},"group":{"read":true,"write":false},"everyone":{"read":false,"write":false}}';
ALTER TABLE directory_state ADD COLUMN export_disabled integer NOT NULL DEFAULT 0 CHECK(export_disabled IN(0,1));
CREATE TABLE yourspace_registrations(user_id text PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,created_at bigint NOT NULL);
CREATE TABLE resources (
 id text PRIMARY KEY, kind text NOT NULL CHECK(kind IN('folder','document')),
 parent_id text REFERENCES resources(id) ON DELETE RESTRICT,
 owner_id text NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 group_id text NOT NULL REFERENCES groups(id) ON DELETE RESTRICT,
 policy jsonb NOT NULL DEFAULT '{}', group_policies jsonb NOT NULL DEFAULT '{}', user_policies jsonb NOT NULL DEFAULT '{}',
 inherit_permissions integer NOT NULL DEFAULT 1 CHECK(inherit_permissions IN(0,1)),
 export_disabled integer NOT NULL DEFAULT 0 CHECK(export_disabled IN(0,1)),
 trashed integer NOT NULL DEFAULT 0 CHECK(trashed IN(0,1)), acl_revision bigint NOT NULL DEFAULT 1,
 CHECK(parent_id IS NULL OR parent_id<>id),
 CHECK(jsonb_typeof(policy)='object' AND jsonb_typeof(group_policies)='object' AND jsonb_typeof(user_policies)='object')
);
CREATE INDEX resources_parent ON resources(parent_id);
CREATE TABLE documents (
 id text PRIMARY KEY REFERENCES resources(id) ON DELETE RESTRICT,
 title text NOT NULL CHECK(length(btrim(title)) BETWEEN 1 AND 200), format text NOT NULL,
 local_revision bigint NOT NULL DEFAULT 0, published_revision bigint, provider_revision bigint,
 preview_generation bigint NOT NULL DEFAULT 0, preview_job_id text,
 created_at bigint NOT NULL, metadata_revision bigint NOT NULL DEFAULT 1
);
CREATE TABLE document_versions (
 document_id text NOT NULL REFERENCES documents(id) ON DELETE RESTRICT,
 revision bigint NOT NULL CHECK(revision>0), digest text NOT NULL,
 size bigint NOT NULL CHECK(size>=0), author_id text REFERENCES users(id) ON DELETE RESTRICT,
 created_at bigint NOT NULL, PRIMARY KEY(document_id,revision)
);
CREATE FUNCTION resource_hierarchy_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 -- Common lock orders hierarchy/ACL mutations across repository and direct SQL clients.
 PERFORM id FROM directory_state WHERE id=1 FOR UPDATE;
 IF NEW.kind<>'document' AND EXISTS(SELECT 1 FROM documents WHERE id=NEW.id) THEN RAISE EXCEPTION 'DOCUMENT_RESOURCE_REQUIRED' USING ERRCODE='23514'; END IF;
 IF NEW.kind<>'folder' AND EXISTS(SELECT 1 FROM resources WHERE parent_id=NEW.id) THEN RAISE EXCEPTION 'PARENT_MUST_BE_FOLDER' USING ERRCODE='23514'; END IF;
 IF NEW.parent_id IS NOT NULL THEN
  IF NOT EXISTS(SELECT 1 FROM resources WHERE id=NEW.parent_id AND kind='folder' AND trashed=0) THEN
   RAISE EXCEPTION 'INVALID_PARENT' USING ERRCODE='23514';
  END IF;
  IF EXISTS(WITH RECURSIVE ancestors AS (
    SELECT id,parent_id,ARRAY[id] AS visited FROM resources WHERE id=NEW.parent_id
    UNION ALL SELECT r.id,r.parent_id,a.visited||r.id FROM resources r JOIN ancestors a ON r.id=a.parent_id WHERE NOT r.id=ANY(a.visited)
   ) SELECT 1 FROM ancestors WHERE id=NEW.id OR cardinality(visited)>32) THEN
   RAISE EXCEPTION 'RESOURCE_CYCLE_OR_DEPTH' USING ERRCODE='23514';
  END IF;
 END IF;
 IF TG_OP='UPDATE' THEN NEW.acl_revision=OLD.acl_revision+1; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER resources_guard BEFORE INSERT OR UPDATE ON resources FOR EACH ROW EXECUTE FUNCTION resource_hierarchy_guard();
CREATE TRIGGER resources_acl AFTER INSERT OR UPDATE OR DELETE ON resources FOR EACH STATEMENT EXECUTE FUNCTION directory_acl_changed();

CREATE FUNCTION document_resource_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM resources WHERE id=NEW.id AND kind='document') THEN RAISE EXCEPTION 'DOCUMENT_RESOURCE_REQUIRED' USING ERRCODE='23514'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER documents_resource_guard BEFORE INSERT OR UPDATE OF id ON documents FOR EACH ROW EXECUTE FUNCTION document_resource_guard();
