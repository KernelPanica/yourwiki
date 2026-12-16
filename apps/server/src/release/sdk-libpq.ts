// Generated from YourWorkspace SDK starter/postgres/libpq-options.json.
const parameters:Record<string,string> = {
  "sslmode": "PGSSLMODE", "sslrootcert": "PGSSLROOTCERT", "sslcert": "PGSSLCERT",
  "sslkey": "PGSSLKEY", "sslpassword": "PGSSLPASSWORD", "connect_timeout": "PGCONNECT_TIMEOUT",
  "application_name": "PGAPPNAME", "options": "PGOPTIONS", "target_session_attrs": "PGTARGETSESSIONATTRS",
  "channel_binding": "PGCHANNELBINDING", "gssencmode": "PGGSSENCMODE", "require_auth": "PGREQUIREAUTH",
  "passfile": "PGPASSFILE", "service": "PGSERVICE"
};
export function applyLibpqOptions(url:URL,env:NodeJS.ProcessEnv,allowed?:readonly string[]) {
  for(const [key,value] of url.searchParams){
    if(!Object.hasOwn(parameters,key) || (allowed && !allowed.includes(key))){
      const label=key.slice(0,96).replace(/[^a-zA-Z0-9_.-]/g,'?') || '(empty)';
      throw Error('Unsupported PostgreSQL backup connection option: '+label);
    }
    env[parameters[key]!] = value;
  }
}
