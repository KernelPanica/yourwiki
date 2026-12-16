-- Native PostgreSQL directory foundation. Runtime PostgreSQL selection remains disabled.
-- Millisecond timestamps use bigint; int4 cannot represent current application timestamps.
CREATE TABLE directory_state (id integer PRIMARY KEY CHECK(id=1), acl_epoch bigint NOT NULL DEFAULT 0);
INSERT INTO directory_state(id) VALUES(1);
CREATE TABLE users (
 id text PRIMARY KEY, username text NOT NULL UNIQUE, display_name text NOT NULL,
 password_hash text NOT NULL CHECK(password_hash='!'),
 active integer NOT NULL DEFAULT 1 CHECK(active IN(0,1)),
 admin_role text NOT NULL DEFAULT 'member' CHECK(admin_role IN('member','simple','giga')),
 auth_version bigint NOT NULL DEFAULT 1,
 trashed_at bigint, purged_at bigint,
 can_invite integer NOT NULL DEFAULT 0 CHECK(can_invite IN(0,1)),
 CHECK(active=0 OR (trashed_at IS NULL AND purged_at IS NULL))
);
CREATE TABLE groups (id text PRIMARY KEY, name text NOT NULL UNIQUE, trashed_at bigint, purged_at bigint);
CREATE TABLE memberships (
 user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 group_id text NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
 PRIMARY KEY(user_id,group_id)
);
CREATE TABLE yourspace_identities (
 issuer text NOT NULL, subject text NOT NULL,
 user_id text NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 PRIMARY KEY(issuer,subject), UNIQUE(issuer,user_id)
);
CREATE FUNCTION directory_acl_changed() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 UPDATE directory_state SET acl_epoch=acl_epoch+1 WHERE id=1;
 RETURN NULL;
END $$;
CREATE TRIGGER users_acl AFTER INSERT OR UPDATE OR DELETE ON users FOR EACH STATEMENT EXECUTE FUNCTION directory_acl_changed();
CREATE TRIGGER groups_acl AFTER INSERT OR UPDATE OR DELETE ON groups FOR EACH STATEMENT EXECUTE FUNCTION directory_acl_changed();
CREATE TRIGGER memberships_acl AFTER INSERT OR UPDATE OR DELETE ON memberships FOR EACH STATEMENT EXECUTE FUNCTION directory_acl_changed();
CREATE FUNCTION directory_user_guard() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 -- Serialize last-administrator decisions across processes, before counting administrators.
 PERFORM pg_advisory_xact_lock(7681054001);
 IF OLD.active=1 AND OLD.admin_role='giga' AND
    (TG_OP='DELETE' OR NEW.active<>1 OR NEW.admin_role<>'giga') AND
    NOT EXISTS(SELECT 1 FROM users WHERE id<>OLD.id AND active=1 AND admin_role='giga') THEN
  RAISE EXCEPTION 'LAST_GIGA' USING ERRCODE='23514';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 IF OLD.password_hash IS DISTINCT FROM NEW.password_hash OR OLD.active IS DISTINCT FROM NEW.active THEN
  NEW.auth_version=OLD.auth_version+1;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER users_guard BEFORE UPDATE OR DELETE ON users FOR EACH ROW EXECUTE FUNCTION directory_user_guard();
CREATE FUNCTION directory_purge_identity() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.purged_at IS NOT NULL THEN DELETE FROM yourspace_identities WHERE user_id=NEW.id; END IF;
 RETURN NULL;
END $$;
CREATE TRIGGER users_purge_identity AFTER UPDATE OF purged_at ON users FOR EACH ROW EXECUTE FUNCTION directory_purge_identity();
