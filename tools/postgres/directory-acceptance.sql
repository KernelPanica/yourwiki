\set ON_ERROR_STOP on
INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('admin','admin','Administrator','!','giga'),('member','member','Member','!','member');
INSERT INTO groups(id,name) VALUES('team','Team');
INSERT INTO memberships VALUES('member','team');
INSERT INTO yourspace_identities VALUES('https://identity.test','subject','member');
UPDATE users SET display_name='Updated' WHERE id='member';
DO $$ BEGIN
 IF (SELECT auth_version FROM users WHERE id='member')<>1 THEN RAISE EXCEPTION 'profile change revoked sessions'; END IF;
 BEGIN UPDATE users SET active=0 WHERE id='admin'; RAISE EXCEPTION 'last admin accepted'; EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN INSERT INTO users VALUES('bad','bad','Bad','password',1,'member',1,NULL,NULL,0); RAISE EXCEPTION 'local password accepted'; EXCEPTION WHEN check_violation THEN NULL; END;
 BEGIN INSERT INTO memberships VALUES('missing','team'); RAISE EXCEPTION 'foreign key accepted'; EXCEPTION WHEN foreign_key_violation THEN NULL; END;
 BEGIN INSERT INTO memberships VALUES('member','team'); RAISE EXCEPTION 'duplicate membership accepted'; EXCEPTION WHEN unique_violation THEN NULL; END;
END $$;
UPDATE users SET active=0 WHERE id='member';
UPDATE users SET purged_at=1796428800000 WHERE id='member';
DO $$ BEGIN
 IF (SELECT auth_version FROM users WHERE id='member')<>2 THEN RAISE EXCEPTION 'auth version not incremented'; END IF;
 IF EXISTS(SELECT 1 FROM yourspace_identities WHERE user_id='member') THEN RAISE EXCEPTION 'purged identity retained'; END IF;
 IF (SELECT acl_epoch FROM directory_state WHERE id=1)<5 THEN RAISE EXCEPTION 'ACL invalidation missing'; END IF;
END $$;
