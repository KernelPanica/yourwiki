/** Explicit repository dialect selection. No SQL text is parsed or rewritten here.
 * Native SQLite handles lack a dialect marker and keep their original statements.
 */
export function repositorySql(db:unknown,sqlite:string,postgres:string):string {
 return (db as {dialect?:string})?.dialect==='postgres'?postgres:sqlite;
}
