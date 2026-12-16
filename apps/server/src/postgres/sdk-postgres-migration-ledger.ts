import { createHash } from 'node:crypto';

export type MigrationEntry={version:string|number;checksum:string};
export function checksumMigrations(sql:readonly string[]) {
  return sql.map((statement,index)=>({
    version:index+1,
    checksum:createHash('sha256').update(statement).digest('hex'),
    sql:statement,
  }));
}
export function historyError(reason:string,version:string|number){
  const step=String(version).replace(/[^a-zA-Z0-9._-]/g,'?').slice(0,128);
  const error=new Error('PostgreSQL migration history mismatch ('+reason+'): '+step);
  error.name='MigrationHistoryError';
  return error;
}
// Applied history must be an exact prefix of the shipped, ordered migrations.
export function appliedPrefix(shipped:readonly MigrationEntry[],applied:readonly MigrationEntry[]):number {
  for(let i=0;i<applied.length;i++){
    const row=applied[i]!,expected=shipped[i];
    if(!expected)throw historyError('step unknown to this image',row.version);
    if(String(expected.version)!==String(row.version))
      throw historyError('unexpected step, expected '+String(expected.version),row.version);
    if(expected.checksum!==row.checksum)throw historyError('checksum mismatch',row.version);
  }
  return applied.length;
}
export function checkedMigrationVersion(shipped:readonly MigrationEntry[],version:number,applied?:readonly MigrationEntry[]):number {
  if(!Number.isSafeInteger(version)||version<0||version>shipped.length)
    throw historyError('unsupported schema version',version);
  if(applied&&appliedPrefix(shipped,applied)!==version)
    throw historyError('ledger disagrees with schema version',version);
  return version;
}
