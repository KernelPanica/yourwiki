import {sessionPolicyMigration} from '../auth/session-policy-schema.ts';
import {productTourMigration} from '../auth/product-tour-schema.ts';
import {sessionDeviceMigration} from '../auth/session-device-schema.ts';
import {apiKeySchema} from '../auth/api-key-schema.ts';
import {appliedPrefix,historyError} from '@yourworkspace/postgres/migration-ledger';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {providerNames,supportsDriveMounts} from '../providers/installed-providers.ts';
import {productSchemaChecksum,productSchemaVersion,productSourceChecksums} from './product-schema.generated.ts';
import {providerOperationTimelineSchema} from '../providers/provider-operation-timeline-schema.ts';
import {providerOperationTimelineScopedSchema} from '../providers/provider-operation-timeline-scoped-schema.ts';

/** A synchronous PostgreSQL connection. All calls must use the same session. */
export type ProductSchemaDatabase = import('./runtime.ts').PostgresDatabase;
const applicationId=0x5957494b;
/** Append native PostgreSQL migrations here; never change an installed entry. */
const operationTimelineSql=providerOperationTimelineSchema(true);
const scopedOperationTimelineSql=providerOperationTimelineScopedSchema();
export const productSchemaMigrations=[{version:1,checksum:productSchemaChecksum,sql:readFileSync(new URL('./product-schema.sql',import.meta.url),'utf8')},{version:2,checksum:createHash('sha256').update(operationTimelineSql).digest('hex'),sql:operationTimelineSql},{version:3,checksum:createHash('sha256').update(apiKeySchema(true)).digest('hex'),sql:apiKeySchema(true)},{version:4,checksum:createHash('sha256').update(scopedOperationTimelineSql).digest('hex'),sql:scopedOperationTimelineSql},{version:5,checksum:createHash('sha256').update(sessionDeviceMigration).digest('hex'),sql:sessionDeviceMigration},{version:6,checksum:createHash('sha256').update(productTourMigration).digest('hex'),sql:productTourMigration},{version:7,checksum:createHash('sha256').update(sessionPolicyMigration).digest('hex'),sql:sessionPolicyMigration}] as const;
// Source snapshot 83 was first shipped with native steps 1..3. Native-only
// append migrations may be pending without changing that source snapshot.
const sourceSnapshotNativeSteps=7;

async function installed(db:ProductSchemaDatabase):Promise<boolean> {
 return Boolean((await db.prepare("SELECT to_regclass('public.yourwiki_product_state') IS NOT NULL AS installed").get())?.installed);
}
async function validateLedger(db:ProductSchemaDatabase):Promise<number> {
 const marker=(await db.prepare('SELECT application_id,schema_version,schema_checksum FROM yourwiki_product_state WHERE id=1').get());
 if(!marker||Number(marker.application_id)!==applicationId)throw Error('Refusing to modify a foreign or legacy database');
 if(Number(marker.schema_version)>productSchemaVersion)throw historyError('source step unknown to this image',marker.schema_version);
 const native=(await db.prepare('SELECT version,checksum FROM yourwiki_product_migrations ORDER BY version').all());
 appliedPrefix(productSchemaMigrations,native);
 if((Number(marker.schema_version)===83 && native.length<3) || (Number(marker.schema_version)===productSchemaVersion && native.length<sourceSnapshotNativeSteps))
   throw historyError('missing applied native step',productSchemaMigrations[native.length]!.version);
 const source=(await db.prepare('SELECT version,checksum FROM schema_migrations ORDER BY version').all());
 appliedPrefix(productSourceChecksums.map((checksum,index)=>({version:index+1,checksum})),source);
 if(source.length!==Number(marker.schema_version))throw historyError('inconsistent source ledger',Math.min(source.length,Number(marker.schema_version))+1);
 if(native.length===productSchemaMigrations.length&&(Number(marker.schema_version)!==productSchemaVersion||marker.schema_checksum!==productSchemaChecksum))throw historyError('schema marker mismatch',marker.schema_version);
 return native.length;
}
async function validateProviders(db:ProductSchemaDatabase):Promise<void> {
 const connected=(await db.prepare('SELECT DISTINCT provider FROM provider_connections WHERE enabled=1').all()) as {provider:string}[];
 const missing=connected.filter(row=>!providerNames.some(name=>name===row.provider));
 if(missing.length)throw Error('Storage drivers required by this workspace: '+missing.map(row=>row.provider).join(', '));
 if(!supportsDriveMounts&&(await db.prepare('SELECT 1 FROM rclone_drive_mounts m JOIN provider_connections p ON p.id=m.connection_id WHERE p.enabled=1 LIMIT 1').get()))throw Error('This workspace requires the Google Drive rclone transport');
}
/** Validate an existing product database without applying migrations. */
export async function assertPostgresProductSchema(db:ProductSchemaDatabase,allowPendingMigrations=false):Promise<void> {
 if(!(await installed(db)))throw Error('Not an initialized YourWiki product database');
 if((await validateLedger(db))!==productSchemaMigrations.length&&!allowPendingMigrations)throw Error('Database schema requires an explicit migration');
 (await validateProviders(db));
}
/** Explicit bootstrap/migration entry point; never opens or copies a SQLite database. */
export async function initializePostgresProductSchema(db:ProductSchemaDatabase):Promise<void> {
 (await db.transaction(async ()=>{
  (await db.exec('SET LOCAL search_path = public, pg_catalog; SELECT pg_advisory_xact_lock(7681054001)'));
  const exists=(await installed(db));
  let applied=0;
  if(exists){applied=(await validateLedger(db));(await validateProviders(db));if(applied===productSchemaMigrations.length)return;}
  else {
   const foreign=(await db.prepare("SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p','v','m','f','S') UNION ALL SELECT 1 FROM pg_proc WHERE pronamespace='public'::regnamespace LIMIT 1").get());
   if(foreign)throw Error('Refusing to modify a foreign or legacy database');
   (await db.exec(`CREATE TABLE yourwiki_product_state(id integer PRIMARY KEY CHECK(id=1),application_id bigint NOT NULL,schema_version integer NOT NULL,schema_checksum text NOT NULL);
CREATE TABLE yourwiki_product_migrations(version integer PRIMARY KEY,checksum text NOT NULL);
CREATE TABLE schema_migrations(version integer PRIMARY KEY,checksum text NOT NULL);`));
  }
  for(const entry of productSchemaMigrations.slice(applied)){
   if(createHash('sha256').update(entry.sql).digest('hex')!==entry.checksum)throw historyError('packaged checksum mismatch',entry.version);
   (await db.exec(entry.sql));
   (await db.prepare('INSERT INTO yourwiki_product_migrations(version,checksum) VALUES(?,?)').run(entry.version,entry.checksum));
  }
  for(const [index,checksum] of productSourceChecksums.entries())(await db.prepare('INSERT INTO schema_migrations(version,checksum) VALUES(?,?) ON CONFLICT(version) DO NOTHING').run(index+1,checksum));
  (await db.prepare('INSERT INTO yourwiki_product_state(id,application_id,schema_version,schema_checksum) VALUES(1,?,?,?) ON CONFLICT(id) DO UPDATE SET schema_version=excluded.schema_version,schema_checksum=excluded.schema_checksum').run(applicationId,productSchemaVersion,productSchemaChecksum));
  (await assertPostgresProductSchema(db));
 }).immediate());
}

