import {open, constants} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {integrationOrigin, issuerOrigin, oidcIssuer, type YourspaceLoginOptions} from './yourspace-oidc.ts';

export async function configuredYourspaceLogin(env: NodeJS.ProcessEnv): Promise<YourspaceLoginOptions | undefined> {
  if(env.YOURWIKI_AUTH_MODE&& !['yourspace','oidc'].includes(env.YOURWIKI_AUTH_MODE))throw Error('INVALID_AUTH_MODE');
  const external=env.YOURWIKI_AUTH_MODE==='oidc';
  if(external&&(env.YOURWIKI_YOURSPACE_INTEGRATION_BEARER==='1'||env.YOURWIKI_YOURSPACE_EXTERNAL_BEARER==='1'||env.YOURWIKI_YOURSPACE_INTERNAL_URL))throw Error('INVALID_OIDC_CONFIG');
  const clientId = (external?env.YOURWIKI_OIDC_CLIENT_ID:env.YOURWIKI_YOURSPACE_CLIENT_ID);
  const file = (external?env.YOURWIKI_OIDC_CLIENT_SECRET_FILE:env.YOURWIKI_YOURSPACE_CLIENT_SECRET_FILE);
  const issuer = (external?env.YOURWIKI_OIDC_ISSUER:env.YOURWIKI_YOURSPACE_ISSUER);
  const internalUrl = env.YOURWIKI_YOURSPACE_INTERNAL_URL;
  const integrationBearer = env.YOURWIKI_YOURSPACE_INTEGRATION_BEARER === '1';
  const integrationExternalBearer = env.YOURWIKI_YOURSPACE_EXTERNAL_BEARER === '1';
  if (!external && !issuer && !clientId && !file && !integrationBearer && !integrationExternalBearer) return undefined;
  if (!clientId || !file || !isAbsolute(file) || !issuer ||
      ((integrationBearer || integrationExternalBearer) && !internalUrl)) {
    throw Error('INVALID_YOURSPACE_CONFIG');
  }
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 1024 || (stat.mode & 0o077) !== 0) throw Error('INVALID_YOURSPACE_CONFIG');
    const secret = (await handle.readFile('utf8')).trim();
    if (!secret || secret.length > 512) throw Error('INVALID_YOURSPACE_CONFIG');
    return {mode:external?'oidc':'yourspace',issuer: external?oidcIssuer(issuer):issuerOrigin(issuer), clientId, clientSecret: secret, integrationBearer, integrationExternalBearer,
      statusUrl: external ? env.YOURWIKI_OIDC_STATUS_URL : undefined,
      integrationOrigin: internalUrl ? integrationOrigin(internalUrl) : undefined};
  } finally {
    await handle.close();
  }
}
