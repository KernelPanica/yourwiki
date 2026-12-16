/** Metadata-only status projection and journal. No identity, credential, source bytes or fingerprints. */
export function providerOperationTimelineSchema(postgres=false):string {
 const now=postgres?"COALESCE(NULLIF(current_setting('yourwiki.operation_time',true),''),CAST(CAST(EXTRACT(EPOCH FROM clock_timestamp())*1000 AS BIGINT) AS text))::bigint":"CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)";
 const json=(fields:Record<string,string>)=>(postgres?'jsonb_build_object':'json_object')+'('+Object.entries(fields).map(([key,value])=>`'${key}',${value}`).join(',')+')'+(postgres?'::text':'');
 const least=postgres?'least':'min';
 const deliveryCodes="'SOURCE_SAVE_UNSUPPORTED','PROVIDER_UNKNOWN','PROVIDER_UNAVAILABLE','PROVIDER_CONFLICT','PROVIDER_CONFIG_CHANGED','PROVIDER_SOURCE_CHANGED','ACCESS_DENIED'";
 const syncCodes="'CONFLICT','OFFICE_ACTIVE','SAVE_PENDING','PROVIDER_CONFIG_CHANGED','PROVIDER_SOURCE_CHANGED','PROVIDER_CONFLICT','PROVIDER_UNAVAILABLE','PROVIDER_EXPORT_LIMIT','INGRESS_QUOTA','INGRESS_INTERRUPTED'";
 const actionCodes="'SESSION_REQUIRED','ACCESS_DENIED','NOT_FOUND',"+syncCodes;
 const safe=(code:string,codes:string,fallback='NULL')=>`CASE WHEN ${code} IN (${codes}) THEN ${code} ELSE ${fallback} END`;
 const delivery=(state:string,error:string)=>json({documentId:'document_id',kind:"'source'",localRevision:'local_revision',providerRevision:'provider_revision',operationId:'attempt_id',errorCode:error,state});
 const sync=(state:string,error:string)=>json({documentId:'document_id',kind:"'incoming'",localRevision:'local_revision',providerRevision:'provider_revision',snapshotId:"CASE WHEN snapshot_state!='discarded' THEN snapshot_id ELSE NULL END",errorCode:error,state});
 const action=json({requestId:'action_id',documentId:'document_id',action:'action_kind',state:'action_state',errorCode:"CASE WHEN action_error IS NULL THEN NULL ELSE "+safe('action_error',actionCodes,"'PROVIDER_UNAVAILABLE'")+" END"});
 const sequence=postgres?'BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY':'INTEGER PRIMARY KEY AUTOINCREMENT';
 const schema=`
CREATE TABLE provider_operation_events(id ${sequence},document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,kind TEXT NOT NULL CHECK(kind IN ('delivery','sync','action')),server_time BIGINT NOT NULL,status TEXT NOT NULL);
CREATE INDEX provider_operation_document_cursor ON provider_operation_events(document_id,id);
CREATE TABLE provider_operation_heads(document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,kind TEXT NOT NULL,status TEXT NOT NULL,PRIMARY KEY(document_id,kind));
CREATE TABLE provider_operation_deadlines(document_id TEXT NOT NULL REFERENCES documents(id) ON DELETE CASCADE,kind TEXT NOT NULL,due_at BIGINT NOT NULL,status TEXT NOT NULL,PRIMARY KEY(document_id,kind));
CREATE INDEX provider_operation_due ON provider_operation_deadlines(due_at,document_id);
CREATE TABLE provider_operation_latest_actions(document_id TEXT PRIMARY KEY REFERENCES documents(id) ON DELETE CASCADE,action_id TEXT NOT NULL);
CREATE TABLE provider_operation_capture_requests(document_id TEXT PRIMARY KEY);
CREATE TABLE provider_operation_pending(document_id TEXT PRIMARY KEY);
INSERT INTO provider_operation_latest_actions(document_id,action_id) SELECT d.id,(SELECT a.id FROM provider_sync_actions a WHERE a.document_id=d.id ORDER BY CASE WHEN a.state='queued' THEN 0 ELSE 1 END,COALESCE(a.completed_at,a.created_at) DESC,a.id DESC LIMIT 1) FROM documents d WHERE EXISTS(SELECT 1 FROM provider_sync_actions a WHERE a.document_id=d.id);
CREATE VIEW provider_operation_values AS
WITH base AS NOT MATERIALIZED (
 SELECT d.id AS document_id,d.local_revision,d.provider_revision,b.document_id AS bound,b.confirmed_revision,c.enabled,c.revision AS connection_revision,
 a.id AS attempt_id,a.state AS attempt_state,a.error_code AS attempt_error,a.lease_until AS attempt_until,aj.state AS attempt_job_state,aj.lease_until AS attempt_job_until,
 pj.state AS pending_state,pj.error_code AS pending_error,
 i.id AS snapshot_id,i.state AS snapshot_state,i.error_code AS snapshot_error,i.connection_revision AS snapshot_connection_revision,i.lease_until AS snapshot_until,
 ij.state AS ingress_job_state,ij.lease_until AS ingress_job_until,s.lease_until AS slot_until,
 sj.state AS scheduled_state,sj.lease_until AS scheduled_until,sj.error_code AS scheduled_error,
 (SELECT error_code FROM provider_sync_actions r WHERE r.job_id=checks.job_id AND r.state='refused' LIMIT 1) AS refused_error,
 la.id AS action_id,la.kind AS action_kind,la.state AS action_state,la.error_code AS action_error
 FROM documents d LEFT JOIN provider_source_bindings b ON b.document_id=d.id LEFT JOIN provider_connections c ON c.id=b.connection_id
 LEFT JOIN provider_delivery_attempts a ON a.document_id=d.id AND a.state NOT IN ('confirmed','retired') LEFT JOIN jobs aj ON aj.id=a.lease_job_id
 LEFT JOIN provider_delivery_requests pr ON pr.document_id=d.id LEFT JOIN jobs pj ON pj.id=pr.delivery_job_id
 LEFT JOIN provider_ingress_snapshots i ON i.id=(SELECT x.id FROM provider_ingress_snapshots x WHERE x.document_id=d.id ORDER BY x.generation DESC LIMIT 1)
 LEFT JOIN jobs ij ON ij.id=i.lease_job_id LEFT JOIN worker_slots s ON s.name='provider-source' AND s.token=i.slot_token
 LEFT JOIN provider_sync_checks checks ON checks.document_id=d.id LEFT JOIN jobs sj ON sj.id=checks.job_id
 LEFT JOIN provider_operation_latest_actions last_action ON last_action.document_id=d.id LEFT JOIN provider_sync_actions la ON la.id=last_action.action_id
 WHERE NOT EXISTS(SELECT 1 FROM resource_tombstones tombstone WHERE tombstone.resource_id=d.id)
), states AS NOT MATERIALIZED (
 SELECT base.*,
 CASE WHEN bound IS NULL THEN 'local_only' WHEN attempt_id IS NOT NULL THEN CASE WHEN attempt_state='prepared' THEN 'pending' WHEN attempt_state='writing' THEN CASE WHEN attempt_until>${now} AND attempt_job_state='running' AND attempt_job_until>${now} THEN 'sending' ELSE 'unknown' END ELSE attempt_state END WHEN provider_revision=local_revision AND confirmed_revision=local_revision THEN 'confirmed' WHEN enabled=0 OR pending_state='failed' THEN 'blocked' ELSE 'pending' END AS delivery_state,
 CASE WHEN bound IS NULL THEN 'local_only' WHEN snapshot_state='conflict' THEN 'conflict' WHEN enabled=0 OR (snapshot_state IN ('staged','pending','receiving') AND snapshot_connection_revision!=connection_revision) THEN 'blocked' WHEN snapshot_state='staged' THEN 'staged' WHEN snapshot_state IN ('pending','receiving') THEN CASE WHEN snapshot_until>${now} AND ingress_job_state='running' AND ingress_job_until>${now} AND slot_until>${now} THEN 'checking' ELSE 'interrupted' END WHEN snapshot_state='failed' THEN 'failed' WHEN snapshot_state='discarding' THEN 'cleanup' WHEN scheduled_state='queued' THEN 'scheduled' WHEN scheduled_state='running' THEN CASE WHEN scheduled_until>${now} THEN 'checking' ELSE 'interrupted' END WHEN scheduled_state='failed' OR (scheduled_state='succeeded' AND refused_error IS NOT NULL) THEN CASE WHEN (CASE WHEN scheduled_state='failed' THEN scheduled_error ELSE refused_error END) IN ('PROVIDER_CONFIG_CHANGED','INGRESS_QUOTA') THEN 'blocked' ELSE 'failed' END WHEN snapshot_state='applied' THEN 'applied' ELSE 'idle' END AS sync_state
 FROM base
), values_with_errors AS NOT MATERIALIZED (
 SELECT states.*,
 CASE WHEN bound IS NULL THEN NULL WHEN attempt_id IS NOT NULL THEN ${safe('attempt_error',deliveryCodes,"CASE WHEN delivery_state='unknown' THEN 'PROVIDER_UNKNOWN' ELSE NULL END")} WHEN provider_revision=local_revision AND confirmed_revision=local_revision THEN NULL WHEN enabled=0 THEN 'PROVIDER_CONFIG_CHANGED' WHEN pending_state='failed' THEN ${safe('pending_error',deliveryCodes,"'PROVIDER_UNAVAILABLE'")} ELSE NULL END AS delivery_error,
 CASE WHEN bound IS NULL THEN NULL WHEN snapshot_state='conflict' THEN ${safe('snapshot_error',syncCodes,"'CONFLICT'")} WHEN enabled=0 OR (snapshot_state IN ('staged','pending','receiving') AND snapshot_connection_revision!=connection_revision) THEN 'PROVIDER_CONFIG_CHANGED' WHEN snapshot_state IN ('pending','receiving') THEN CASE WHEN sync_state='interrupted' THEN 'INGRESS_INTERRUPTED' ELSE NULL END WHEN snapshot_state='failed' THEN ${safe('snapshot_error',syncCodes,"'INGRESS_INTERRUPTED'")} WHEN snapshot_state IN ('staged','discarding') THEN NULL WHEN scheduled_state='queued' THEN ${safe('scheduled_error',syncCodes)} WHEN scheduled_state='running' THEN CASE WHEN sync_state='interrupted' THEN 'INGRESS_INTERRUPTED' ELSE NULL END WHEN scheduled_state='failed' THEN ${safe('scheduled_error',syncCodes,"'PROVIDER_UNAVAILABLE'")} WHEN scheduled_state='succeeded' AND refused_error IS NOT NULL THEN ${safe('refused_error',syncCodes,"'PROVIDER_UNAVAILABLE'")} ELSE NULL END AS sync_error
 FROM states
)
 SELECT document_id,'delivery' AS kind,${delivery('delivery_state','delivery_error')} AS status,
 CASE WHEN delivery_state='sending' THEN ${least}(attempt_until,attempt_job_until) ELSE NULL END AS due_at,
 CASE WHEN delivery_state='sending' THEN ${delivery("'unknown'",safe('attempt_error',deliveryCodes,"'PROVIDER_UNKNOWN'"))} ELSE NULL END AS expired_status FROM values_with_errors
 UNION ALL SELECT document_id,'sync',${sync('sync_state','sync_error')},CASE WHEN sync_state='checking' THEN CASE WHEN snapshot_state IN ('pending','receiving') THEN ${least}(snapshot_until,ingress_job_until,slot_until) ELSE scheduled_until END ELSE NULL END,CASE WHEN sync_state='checking' THEN ${sync("'interrupted'","'INGRESS_INTERRUPTED'")} ELSE NULL END FROM values_with_errors
 UNION ALL SELECT document_id,'action',CASE WHEN action_id IS NULL THEN 'null' ELSE ${action} END,NULL,NULL FROM values_with_errors;
`;
 // Append due lease transitions *before* a later write can renew or replace the old deadline.
 const expire=(scope:string)=>`
INSERT INTO provider_operation_events(document_id,kind,server_time,status) SELECT document_id,kind,due_at,status FROM provider_operation_deadlines WHERE document_id IN (${scope}) AND due_at<=${now} ORDER BY due_at,document_id,kind;
UPDATE provider_operation_heads SET status=(SELECT d.status FROM provider_operation_deadlines d WHERE d.document_id=provider_operation_heads.document_id AND d.kind=provider_operation_heads.kind) WHERE document_id IN (${scope}) AND EXISTS(SELECT 1 FROM provider_operation_deadlines d WHERE d.document_id=provider_operation_heads.document_id AND d.kind=provider_operation_heads.kind AND d.due_at<=${now});
DELETE FROM provider_operation_deadlines WHERE document_id IN (${scope}) AND due_at<=${now};`;
 const capture=(scope:string)=>`
INSERT INTO provider_operation_events(document_id,kind,server_time,status) SELECT v.document_id,v.kind,${now},v.status FROM provider_operation_values v LEFT JOIN provider_operation_heads h ON h.document_id=v.document_id AND h.kind=v.kind WHERE v.document_id IN (${scope}) AND (h.document_id IS NULL OR h.status!=v.status) ORDER BY v.document_id,v.kind;
INSERT INTO provider_operation_heads(document_id,kind,status) SELECT document_id,kind,status FROM provider_operation_values WHERE document_id IN (${scope}) ON CONFLICT(document_id,kind) DO UPDATE SET status=excluded.status WHERE provider_operation_heads.status!=excluded.status;
DELETE FROM provider_operation_deadlines WHERE document_id IN (${scope});
INSERT INTO provider_operation_deadlines(document_id,kind,due_at,status) SELECT document_id,kind,due_at,expired_status FROM provider_operation_values WHERE document_id IN (${scope}) AND due_at>${now} AND expired_status IS NOT NULL;`;
 const targets=[
  ['documents','id'],['provider_source_bindings','document_id'],['provider_delivery_requests','document_id'],['provider_delivery_attempts','document_id'],['provider_ingress_snapshots','document_id'],['provider_sync_checks','document_id'],['provider_sync_actions','document_id'],
  ['provider_connections','connection'],['jobs','job'],['worker_slots','slot'],
 ] as const;
 const scope=(type:string,row:string)=>type==='connection'?`SELECT document_id FROM provider_source_bindings WHERE connection_id=${row}.id`:type==='job'?`SELECT document_id FROM provider_delivery_attempts WHERE lease_job_id=${row}.id UNION SELECT document_id FROM provider_delivery_requests WHERE delivery_job_id=${row}.id UNION SELECT document_id FROM provider_ingress_snapshots WHERE lease_job_id=${row}.id UNION SELECT document_id FROM provider_sync_checks WHERE job_id=${row}.id UNION SELECT document_id FROM provider_sync_actions WHERE job_id=${row}.id`:type==='slot'?`SELECT document_id FROM provider_ingress_snapshots WHERE slot_token=${row}.token`:`SELECT ${row}.${type}`;
 let triggers='';
 if(!postgres){
  for(const [table,type] of targets)for(const operation of ['INSERT','UPDATE','DELETE']){
   const before=operation==='INSERT'?scope(type,'NEW'):scope(type,'OLD');
   const after=operation==='DELETE'?scope(type,'OLD'):operation==='UPDATE'?scope(type,'OLD')+' UNION '+scope(type,'NEW'):scope(type,'NEW');
   const pointer=table==='provider_sync_actions'&&operation==='INSERT'?`INSERT INTO provider_operation_latest_actions(document_id,action_id) VALUES(NEW.document_id,NEW.id) ON CONFLICT(document_id) DO UPDATE SET action_id=excluded.action_id;`:'';
   triggers+=`CREATE TRIGGER timeline_${table}_${operation.toLowerCase()}_before BEFORE ${operation} ON ${table} BEGIN ${expire(before)} END;\n`;
   triggers+=`CREATE TRIGGER timeline_${table}_${operation.toLowerCase()}_after AFTER ${operation} ON ${table} BEGIN ${pointer} INSERT INTO provider_operation_pending(document_id) SELECT * FROM (${after}) WHERE 1 ON CONFLICT(document_id) DO NOTHING; INSERT INTO provider_operation_capture_requests(document_id) SELECT * FROM (${after}) WHERE provider_operation_deferred()=0 ON CONFLICT(document_id) DO NOTHING; END;\n`;
  }
  triggers+=`CREATE TRIGGER provider_operation_capture_request AFTER INSERT ON provider_operation_capture_requests BEGIN ${expire('SELECT NEW.document_id')}${capture('SELECT NEW.document_id')} DELETE FROM provider_operation_pending WHERE document_id=NEW.document_id; DELETE FROM provider_operation_capture_requests WHERE document_id=NEW.document_id; END;
CREATE TRIGGER provider_operation_events_immutable_update BEFORE UPDATE ON provider_operation_events BEGIN SELECT RAISE(ABORT,'Operation timeline is append-only'); END;
CREATE TRIGGER provider_operation_events_immutable_delete BEFORE DELETE ON provider_operation_events WHEN EXISTS(SELECT 1 FROM documents WHERE id=OLD.document_id) AND NOT EXISTS(SELECT 1 FROM resource_purge_cleanup WHERE resource_id=OLD.document_id AND state='complete') BEGIN SELECT RAISE(ABORT,'Operation timeline is append-only'); END;
CREATE TRIGGER provider_operation_purge AFTER UPDATE OF state ON resource_purge_cleanup WHEN NEW.state='complete' BEGIN DELETE FROM provider_operation_events WHERE document_id=NEW.resource_id; DELETE FROM provider_operation_heads WHERE document_id=NEW.resource_id; DELETE FROM provider_operation_deadlines WHERE document_id=NEW.resource_id; DELETE FROM provider_operation_latest_actions WHERE document_id=NEW.resource_id; DELETE FROM provider_operation_pending WHERE document_id=NEW.resource_id; END;`;
 }else{
  triggers+=`CREATE FUNCTION provider_operation_expire(ids text[]) RETURNS void LANGUAGE plpgsql AS $$ DECLARE doc text; BEGIN FOR doc IN SELECT unnest(ids) ORDER BY 1 LOOP PERFORM pg_advisory_xact_lock(hashtextextended(doc,142519)); END LOOP; PERFORM set_config('yourwiki.operation_time',CAST(CAST(EXTRACT(EPOCH FROM clock_timestamp())*1000 AS BIGINT) AS text),true); ${expire('SELECT unnest(ids)')} END $$;
CREATE FUNCTION provider_operation_capture(ids text[],materialize boolean DEFAULT true) RETURNS void LANGUAGE plpgsql AS $$ BEGIN IF materialize THEN PERFORM provider_operation_expire(ids); END IF; ${capture('SELECT unnest(ids)')} END $$;\n`;
  for(const [table,type] of targets){
   const pointer=table==='provider_sync_actions'?`IF TG_OP='INSERT' THEN INSERT INTO provider_operation_latest_actions(document_id,action_id) VALUES(NEW.document_id,NEW.id) ON CONFLICT(document_id) DO UPDATE SET action_id=excluded.action_id; END IF;`:'';
   triggers+=`CREATE FUNCTION timeline_${table}() RETURNS trigger LANGUAGE plpgsql AS $$ DECLARE ids text[]; BEGIN IF TG_OP='DELETE' THEN SELECT array_agg(document_id) INTO ids FROM (${scope(type,'OLD')}) affected(document_id); ELSIF TG_OP='UPDATE' THEN SELECT array_agg(document_id) INTO ids FROM (${scope(type,'OLD')} UNION ${scope(type,'NEW')}) affected(document_id); ELSE SELECT array_agg(document_id) INTO ids FROM (${scope(type,'NEW')}) affected(document_id); END IF; IF TG_WHEN='BEFORE' THEN PERFORM provider_operation_expire(COALESCE(ids,ARRAY[]::text[])); ELSE ${pointer} INSERT INTO provider_operation_pending(document_id) SELECT unnest(COALESCE(ids,ARRAY[]::text[])) ON CONFLICT(document_id) DO NOTHING; END IF; IF TG_OP='DELETE' THEN RETURN OLD; END IF; RETURN NEW; END $$;
CREATE TRIGGER timeline_${table}_before BEFORE INSERT OR UPDATE OR DELETE ON ${table} FOR EACH ROW EXECUTE FUNCTION timeline_${table}();
CREATE TRIGGER timeline_${table}_after AFTER INSERT OR UPDATE OR DELETE ON ${table} FOR EACH ROW EXECUTE FUNCTION timeline_${table}();\n`;
  }
  triggers+=`CREATE FUNCTION provider_operation_flush() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM provider_operation_capture(ARRAY[NEW.document_id]::text[]); DELETE FROM provider_operation_pending WHERE document_id=NEW.document_id; RETURN NEW; END $$;
CREATE CONSTRAINT TRIGGER provider_operation_flush AFTER INSERT ON provider_operation_pending DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION provider_operation_flush();
CREATE FUNCTION provider_operation_immutable() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF TG_OP='DELETE' AND (NOT EXISTS(SELECT 1 FROM documents WHERE id=OLD.document_id) OR EXISTS(SELECT 1 FROM resource_purge_cleanup WHERE resource_id=OLD.document_id AND state='complete')) THEN RETURN OLD; END IF; RAISE EXCEPTION 'Operation timeline is append-only'; END $$;
CREATE TRIGGER provider_operation_events_immutable BEFORE UPDATE OR DELETE ON provider_operation_events FOR EACH ROW EXECUTE FUNCTION provider_operation_immutable();
CREATE FUNCTION provider_operation_purge() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.state='complete' THEN DELETE FROM provider_operation_events WHERE document_id=NEW.resource_id; DELETE FROM provider_operation_heads WHERE document_id=NEW.resource_id; DELETE FROM provider_operation_deadlines WHERE document_id=NEW.resource_id; DELETE FROM provider_operation_latest_actions WHERE document_id=NEW.resource_id; DELETE FROM provider_operation_pending WHERE document_id=NEW.resource_id; END IF; RETURN NEW; END $$;
CREATE TRIGGER provider_operation_purge AFTER UPDATE OF state ON resource_purge_cleanup FOR EACH ROW EXECUTE FUNCTION provider_operation_purge();`;
 }
 return schema+triggers+expire('SELECT id FROM documents')+capture('SELECT id FROM documents');
}

