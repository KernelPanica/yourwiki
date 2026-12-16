// Emit a psql migration program. No database URL, password or shell execution is involved.
import {readMigrations} from '../../apps/server/src/postgres/migrations.mjs';
const literal=value=>"'"+value.replaceAll("'","''")+"'";
const migrations=await readMigrations();
process.stdout.write(`\\set ON_ERROR_STOP on
BEGIN;
SELECT pg_advisory_xact_lock(7681054000);
SET LOCAL search_path = public, pg_catalog;
DO $guard$ BEGIN
 IF to_regclass('public.yourwiki_schema_migrations') IS NULL AND EXISTS(
 SELECT 1 FROM pg_class WHERE relnamespace='public'::regnamespace AND relkind IN ('r','p','v','m','f','S')
 ) THEN RAISE EXCEPTION 'Refusing to initialize a nonempty foreign schema'; END IF;
END $guard$;
CREATE TABLE IF NOT EXISTS yourwiki_schema_migrations(version integer PRIMARY KEY, checksum text NOT NULL);
DO $guard$ BEGIN
 IF EXISTS(SELECT 1 FROM (SELECT version,row_number() OVER(ORDER BY version) AS expected FROM yourwiki_schema_migrations) AS ledger WHERE version<>expected) THEN RAISE EXCEPTION 'Wiki migration ledger mismatch'; END IF;
 IF EXISTS(SELECT 1 FROM yourwiki_schema_migrations WHERE version>${migrations.length}) THEN RAISE EXCEPTION 'Unsupported schema version'; END IF;
END $guard$;
`);
for(const [index,{sql,checksum}] of migrations.entries()){
 const version=index+1;
 process.stdout.write(`DO $guard$ BEGIN
 IF EXISTS(SELECT 1 FROM yourwiki_schema_migrations WHERE version=${version} AND checksum<>${literal(checksum)}) THEN RAISE EXCEPTION 'Migration checksum mismatch'; END IF;
END $guard$;
SELECT ${literal(sql)} WHERE NOT EXISTS(SELECT 1 FROM yourwiki_schema_migrations WHERE version=${version})
\\gexec
INSERT INTO yourwiki_schema_migrations VALUES(${version},${literal(checksum)}) ON CONFLICT(version) DO NOTHING;
`);
}
process.stdout.write('COMMIT;\n');
