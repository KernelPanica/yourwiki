#!/bin/sh
# Use only disposable test servers. No published ports or existing volumes.
set -eu
image=${1:?Pass a Wiki image with an SMB or SFTP driver}
prefix="wiki-storage-check-$$"
network=$prefix-net
cleanup() {
 docker rm -fv "$prefix-sftp" "$prefix-smb" >/dev/null 2>&1 || true
 docker network rm "$network" >/dev/null 2>&1 || true
}
docker network create --internal "$network" >/dev/null
trap cleanup EXIT
trap 'exit 1' HUP INT TERM
docker run -d --name "$prefix-sftp" --network "$network" --network-alias sftp atmoz/sftp:alpine wiki:IntegrationPassword123:::upload >/dev/null
docker run -d --name "$prefix-smb" --network "$network" --network-alias smb --tmpfs /share dperson/samba:latest -u 'wiki;IntegrationPassword123' -s 'docs;/share;yes;no;no;wiki' -p >/dev/null
attempt=0
until pin=$(docker exec "$prefix-sftp" cat /etc/ssh/ssh_host_ed25519_key.pub 2>/dev/null); do
 attempt=$((attempt+1)); [ "$attempt" -lt 30 ] || exit 1; sleep 1
done
docker run --rm -i --network "$network" -e WIKI_FIXTURE_HOST_KEY="$pin" --entrypoint node "$image" --input-type=module - <<'JS'
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {installedDrivers} from './apps/server/src/providers/installed-storage.ts';
const protocols=['sftp','smb'].filter(protocol=>Object.hasOwn(installedDrivers,protocol));
assert(protocols.length, 'Expected a network driver in this image');
for (const protocol of protocols) {
 const config={host:protocol,username:'wiki',password:'IntegrationPassword123',...(protocol==='sftp'?{host_key:process.env.WIKI_FIXTURE_HOST_KEY,root:'/upload'}:{share:'docs'})};
 let driver;
 for(let i=0;i<20;i++) {
   try {driver=await installedDrivers[protocol].open({config});break;}
   catch(error){if(i===19)throw error;await new Promise(r=>setTimeout(r,500));}
 }
 try {
   const bytes=Buffer.from('YourWiki network storage installation test');
   const target={digest:createHash('sha256').update(bytes).digest('hex'),size:bytes.length};
   const check=()=>{}, reference='wiki-check.md';
   await driver.create({reference,operationId:randomUUID(),target,source:(async function*(){yield bytes;})(),check});
   assert((await driver.list('',{check})).some(row=>row.reference===reference));
   const remote=await driver.read(reference,{check}),chunks=[];
   for await (const chunk of remote.bytes)chunks.push(chunk);
   assert.deepEqual(Buffer.concat(chunks),bytes);
   console.log(protocol,'create/list/read passed');
 } finally {await driver.close();}
}
JS
