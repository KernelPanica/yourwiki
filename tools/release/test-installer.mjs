import test from 'node:test';import assert from 'node:assert/strict';import {mkdtemp,mkdir,writeFile,readFile,rm,copyFile,lstat} from 'node:fs/promises';import {join} from 'node:path';import {tmpdir} from 'node:os';import {spawnSync} from 'node:child_process';
async function fixture(){const root=await mkdtemp(join(tmpdir(),'yourwiki-installer-')),work=join(root,'project'),bin=join(root,'bin'),calls=join(root,'calls');await mkdir(work);await mkdir(bin);await mkdir(join(work,'docker'));for(const p of ['install.sh','compose.yaml','compose.rclone.yaml','compose.collabora.yaml','Dockerfile','docker/nginx-location.conf','docker/nginx-collabora.conf']){try{await copyFile(new URL('../../'+p,import.meta.url),join(work,p));}catch(e){if(e.code!=='ENOENT')throw e;}}const env={...process.env,PATH:bin+':/usr/bin:/bin',YOURWIKI_TEST_ROOT:root,YOURWIKI_TEST_CALLS:calls,YOURWIKI_RCLONE_DATA:join(root,'drive'),YOURWIKI_RCLONE_RUNTIME:join(root,'runtime'),MOCK_INITIAL:'missing',MOCK_SETUP_FAIL:'0',MOCK_FUSE:'1',MOCK_REMOTE:'0',MOCK_ROOTLESS:'0',MOCK_DOCKER_DENY:'0',MOCK_PUBLIC_FAIL:'0',MOCK_COMPOSE_MISSING:'0',MOCK_COMPOSE_PACKAGE:'v2',MOCK_MOUNT_FAIL:'0',NO_COLOR:'1'};const stub=async(name,body)=>(await writeFile(join(bin,name),'#!/bin/sh\nprintf \'%s\\n\' "'+name+' $*" >> "$YOURWIKI_TEST_CALLS"\n'+body+'\n',{mode:0o700}));await stub('docker',`if [ "$1" = info ]; then
 if [ "$MOCK_DOCKER_DENY" = 1 ];then exit 1;fi
 case "$*" in *OSType*) echo linux;; *SecurityOptions*) if [ "$MOCK_ROOTLESS" = 1 ];then echo rootless;fi;; esac
fi
case "$*" in
 'compose version') if [ "$MOCK_COMPOSE_MISSING" = 1 ] && [ ! -f "$YOURWIKI_TEST_ROOT/compose-installed" ];then exit 1;fi;;
 'context inspect'*) if [ "$MOCK_REMOTE" = 1 ];then echo tcp://remote:2376;else echo unix:///var/run/docker.sock;fi;;
 *'ps -aq rclone') if [ "$MOCK_EXISTING_RCLONE" = 1 ];then echo old-supervisor;fi;;
 *'run --rm --no-deps --entrypoint sh setup -c'*)
  if [ -f "$YOURWIKI_TEST_ROOT/initialized" ] || [ "$MOCK_INITIAL" = complete ];then exit 0;fi
  if [ "$MOCK_INITIAL" = incomplete ];then exit 2;fi
  if [ "$MOCK_INITIAL" = obstructed ];then case "$*" in *'find /data'*) echo /data/old-rclone-runtime;exit 2;; esac;fi
  exit 1;;
 *'run --rm --service-ports setup'*) if [ "$MOCK_SETUP_FAIL" = 0 ];then touch "$YOURWIKI_TEST_ROOT/initialized";fi;;
esac
exit 0`);await stub('id','if [ "$1" = -u ];then echo 1000;else /usr/bin/id "$@";fi');await stub('sudo',`if [ "$1" = docker ];then shift;MOCK_DOCKER_DENY=0 docker "$@";exit $?;fi
if [ "$1" = test ] && [ "$2" = -c ];then test "$MOCK_FUSE" = 1;exit $?;fi
if [ "$1" = mountpoint ];then exit 1;fi
if [ "$1" = mount ] && [ "$MOCK_MOUNT_FAIL" = 1 ];then exit 1;fi
if [ "$1" = findmnt ];then echo shared;fi
case "$*" in *docker-compose-v2*|*docker-compose-plugin*) touch "$YOURWIKI_TEST_ROOT/compose-installed";; esac
case "$1" in
 tee) cat >> "$YOURWIKI_TEST_CALLS";case "$*" in *yourwiki-docker.sources*) touch "$YOURWIKI_TEST_ROOT/docker-repo";;esac;;
 grep) case "$*" in *'/etc/fstab') exit 1;;esac;;
esac
exit 0`);await stub('df',`printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\\n/dev/test 100000000 10000000 %s %s /\\n' "\${MOCK_DISK_AVAILABLE:-90000000}" "\${MOCK_DISK_USED:-10%}"`);await stub('uname','echo Linux');await stub('systemctl','exit 0');await stub('modprobe','exit 0');await stub('mount','exit 0');await stub('mountpoint','exit 1');await stub('findmnt','echo shared');await stub('apt-get','exit 0');await stub('apt-cache',`case "$MOCK_COMPOSE_PACKAGE" in v2) exit 0;; plugin) test "$2" = docker-compose-plugin;; repo) test -f "$YOURWIKI_TEST_ROOT/docker-repo" && test "$2" = docker-compose-plugin;; esac`);await stub('nginx','exit 0');await stub('certbot','exit 0');await stub('curl',`case "$*" in *'/gpg -o '*) for arg do last=$arg;done;echo fixture-key > "$last";; esac;test "$MOCK_PUBLIC_FAIL" = 0`);await stub('getent','echo "192.0.2.10 STREAM wiki.test"');await stub('hostname','echo 192.0.2.10');return {root,work,bin,calls,env};}
const api=['--no-system-setup','--no-proxy','--no-swap','--no-collabora','--no-rclone'];const fuse=['--no-system-setup','--no-proxy','--no-swap','--no-collabora'];
function run(f,args,patch={}){return spawnSync('sh',['install.sh',...args],{cwd:f.work,env:{...f.env,...patch},encoding:'utf8',timeout:10000});}
async function check(action){const f=await fixture();try{await action(f);}finally{await rm(f.root,{recursive:true,force:true});}}
test('clean install initializes workspace before preparing or starting rclone',async ()=>(await check(async f=>{const r=run(f,['--yes',...fuse]);assert.equal(r.status,0,r.stdout+r.stderr);const c=await readFile(f.calls,'utf8');assert(c.indexOf('build web')<c.indexOf('run --rm --service-ports setup'));assert(c.indexOf('run --rm --service-ports setup')<c.indexOf('sudo mount --bind'));assert(c.includes('-f compose.rclone.yaml up -d'));assert(!c.includes('volume inspect'));assert(!c.includes('docker cp'));assert(!c.includes('systemctl enable --now yourwiki-rclone-drive'));assert(!c.split('\n').some(x=>x.includes('compose.rclone.yaml')&&x.includes('run --rm')));})));
test('completed workspace is reused on repeat install without launching setup',async ()=>(await check(async f=>{const r=run(f,['--yes',...api],{MOCK_INITIAL:'complete'});assert.equal(r.status,0,r.stderr);const c=await readFile(f.calls,'utf8');assert(!c.includes('run --rm --service-ports setup'));assert(c.includes('up -d web provider conversion'));})));
test('start-only rejects missing or incomplete workspace before mounts or runtime launch',async ()=>(await check(async f=>{for(const state of ['missing','incomplete']){const r=run(f,['--start-only','--yes',...fuse],{MOCK_INITIAL:state});assert.notEqual(r.status,0);assert.match(r.stderr,/workspace/i);}const c=await readFile(f.calls,'utf8');assert(!c.includes('sudo mount'));assert(!c.includes('up -d'));})));
test('incomplete setup never mounts or starts runtime services',async ()=>(await check(async f=>{const r=run(f,['--yes',...fuse],{MOCK_SETUP_FAIL:'1'});assert.notEqual(r.status,0);const c=await readFile(f.calls,'utf8');assert(!c.includes('sudo mount'));assert(!c.includes('up -d'));})));
test('build-only has no host setup, configuration, mount or container startup side effects',async ()=>(await check(async f=>{const r=run(f,['--build-only']);assert.equal(r.status,0,r.stderr);const c=await readFile(f.calls,'utf8');assert(c.includes('build web'));assert(!/apt-get|sudo mount|service-ports|up -d|systemctl/.test(c));await assert.rejects(lstat(join(f.work,'.env')),{code:'ENOENT'});})));
test('unavailable FUSE, remote daemon and rootless daemon fail clearly with explicit API alternative',async ()=>(await check(async f=>{for(const patch of [{MOCK_FUSE:'0'},{MOCK_REMOTE:'1'},{MOCK_ROOTLESS:'1'}]){const r=run(f,['--start-only','--yes',...fuse],{MOCK_INITIAL:'complete',...patch});assert.notEqual(r.status,0,r.stdout+r.stderr);assert.match(r.stderr,/--no-rclone/);}const c=await readFile(f.calls,'utf8');assert(!c.includes('up -d'));})));
test('explicit API mode does not require or configure FUSE and preserves transport on rerun',async ()=>(await check(async f=>{await writeFile(join(f.work,'.env'),'YOURWIKI_DRIVE_TRANSPORT=api\nCUSTOM_SETTING=keep\n');const r=run(f,['--start-only','--yes',...api.slice(0,-1)],{MOCK_INITIAL:'complete',MOCK_FUSE:'0'});assert.equal(r.status,0,r.stderr);assert((await readFile(join(f.work,'.env'),'utf8')).includes('CUSTOM_SETTING=keep'));assert(!r.stdout.includes('Preparing rclone'));const c=await readFile(f.calls,'utf8');assert(!c.split('\n').some(x=>x.includes('compose.rclone.yaml')&&/ up | run /.test(x)));assert(!c.includes('sudo mount'));})));
test('invalid origins and ports fail before any changes',async ()=>(await check(async f=>{for(const args of [['--public-url','http://example.test'],['--port','99999']]){const r=run(f,[...args,'--yes',...api]);assert.notEqual(r.status,0);}await assert.rejects(lstat(f.calls),{code:'ENOENT'});await assert.rejects(lstat(join(f.work,'.env')),{code:'ENOENT'});})));
test('public HTTPS proxy uses the requested application port and Collabora overlay',async ()=>(await check(async f=>{const r=run(f,['--start-only','--yes','--no-system-setup','--no-swap','--no-rclone','--public-url','https://wiki.test','--port','8443'],{MOCK_INITIAL:'complete'});assert.equal(r.status,0,r.stdout+r.stderr);const c=await readFile(f.calls,'utf8');assert(c.includes('127.0.0.1:8443'));assert(c.includes('certbot --nginx -d wiki.test'));assert(c.includes('compose.collabora.yaml up -d web provider conversion collabora'));const e=await readFile(join(f.work,'.env'),'utf8');assert(e.includes('YOURWIKI_PORT=8443'));assert.equal((await lstat(join(f.work,'.env'))).mode&0o077,0);})));
test('Docker socket permission failure uses sudo without mutating user groups',async ()=>(await check(async f=>{const r=run(f,['--build-only'],{MOCK_DOCKER_DENY:'1'});assert.equal(r.status,0,r.stderr);const c=await readFile(f.calls,'utf8');assert(c.includes('sudo docker'));assert(!c.includes('usermod'));})));
test('setup compose has no FUSE bind while runtime overlay gives only supervisor mount privileges',async()=>{const base=await readFile(new URL('../../compose.yaml',import.meta.url),'utf8'),overlay=await readFile(new URL('../../compose.rclone.yaml',import.meta.url),'utf8');assert(!base.includes(':/data/rclone'));assert(overlay.includes('/dev/fuse'));assert(overlay.includes('SYS_ADMIN'));assert(overlay.includes('service_healthy'));assert(overlay.includes('/run/yourwiki-rclone-drive'));});
test('no-start initializes only and does not mount Drive or start services',async ()=>(await check(async f=>{const r=run(f,['--no-start',...fuse],{MOCK_FUSE:'0'});assert.equal(r.status,0,r.stdout+r.stderr);const c=await readFile(f.calls,'utf8');assert(c.includes('run --rm --service-ports setup'));assert(!c.includes('sudo mount'));assert(!c.includes('up -d'));})));
test('shared mount failure stops before launching containers with a useful alternative',async ()=>(await check(async f=>{const r=run(f,['--start-only','--yes',...fuse],{MOCK_INITIAL:'complete',MOCK_MOUNT_FAIL:'1'});assert.notEqual(r.status,0);assert.match(r.stderr,/--no-rclone/);assert(!(await readFile(f.calls,'utf8')).includes('up -d'));})));
test('Compose installation keeps an existing Docker engine and supports both package names',async ()=>(await check(async f=>{for(const pkg of ['v2','plugin']){await rm(join(f.root,'compose-installed'),{force:true});const r=run(f,['--start-only','--yes','--no-proxy','--no-swap','--no-collabora','--no-rclone'],{MOCK_INITIAL:'complete',MOCK_COMPOSE_MISSING:'1',MOCK_COMPOSE_PACKAGE:pkg});assert.equal(r.status,0,r.stdout+r.stderr);}const c=await readFile(f.calls,'utf8');assert(c.includes('apt-get install -y --no-install-recommends'));assert(!c.includes('docker.io'));})));
test('custom host paths with spaces remain quoted and use escaped fstab fields',async ()=>(await check(async f=>{const data=join(f.root,'custom drive'),runtime=join(f.root,'custom runtime'),r=run(f,['--start-only','--yes',...fuse],{MOCK_INITIAL:'complete',YOURWIKI_RCLONE_DATA:data,YOURWIKI_RCLONE_RUNTIME:runtime});assert.equal(r.status,0,r.stdout+r.stderr);const e=await readFile(join(f.work,'.env'),'utf8');assert(e.includes("YOURWIKI_RCLONE_DATA='"+data+"'"));assert((await readFile(f.calls,'utf8')).includes('custom\\040drive'));})));
test('Debian without a Compose package gets the signed official plugin repository',async ()=>(await check(async f=>{await writeFile(join(f.bin,'dpkg'),'#!/bin/sh\necho amd64\n',{mode:0o700});await writeFile(join(f.bin,'sed'),`#!/bin/sh
case "$*" in *'/etc/os-release') case "$*" in *'^ID='*) echo debian;; *) echo bookworm;;esac;; *) exec /usr/bin/sed "$@";; esac
`,{mode:0o700});const r=run(f,['--start-only','--yes','--no-proxy','--no-swap','--no-collabora','--no-rclone'],{MOCK_INITIAL:'complete',MOCK_COMPOSE_MISSING:'1',MOCK_COMPOSE_PACKAGE:'repo'});assert.equal(r.status,0,r.stdout+r.stderr);const c=await readFile(f.calls,'utf8');assert(c.includes('https://download.docker.com/linux/debian/gpg'));assert(c.includes('Signed-By: /etc/apt/keyrings/yourwiki-docker.asc'));assert(!c.includes('apt-get remove'));})));

test('runtime overlay selection persists while bootstrap remains base-only',async ()=>(await check(async f=>{const r=run(f,['--yes',...fuse]);assert.equal(r.status,0,r.stderr);assert.match(await readFile(join(f.work,'.env'),'utf8'),/COMPOSE_FILE=compose.yaml:compose.rclone.yaml/);const c=await readFile(f.calls,'utf8');assert(c.includes('compose -f compose.yaml run --rm --service-ports setup'));})));
test('switching to API stops the previous container supervisor',async ()=>(await check(async f=>{const r=run(f,['--start-only','--yes',...api],{MOCK_INITIAL:'complete',MOCK_EXISTING_RCLONE:'1'});assert.equal(r.status,0,r.stderr);const c=await readFile(f.calls,'utf8');assert(c.includes('compose.rclone.yaml stop rclone'));assert.match(await readFile(join(f.work,'.env'),'utf8'),/COMPOSE_FILE=compose.yaml\n/);})));

test('leftovers beside workspace block setup before browser launch without deleting anything',async ()=>(await check(async f=>{const r=run(f,['--yes',...api],{MOCK_INITIAL:'obstructed'});assert.notEqual(r.status,0);assert.match(r.stdout,/old-rclone-runtime/);assert.match(r.stderr,/existing data|incomplete workspace/);const c=await readFile(f.calls,'utf8');assert(!c.includes('run --rm --service-ports setup'));assert(!c.includes('up -d'));assert(!c.includes('volume rm'));})));

test('shared mount is isolated from host peer group and prepared before Docker on reboot',async ()=>(await check(async f=>{const r=run(f,['--start-only','--yes',...fuse],{MOCK_INITIAL:'complete'});assert.equal(r.status,0,r.stdout+r.stderr);const c=await readFile(f.calls,'utf8');assert(c.indexOf('sudo mount --make-rprivate')<c.indexOf('sudo mount --make-rshared'));assert(c.includes('Before=docker.service'));assert(c.includes('yourwiki-rclone-shared.service'));assert(c.includes('bind,private'));})));

test('custom web port is applied to WOPI proxy as well as the main site',async ()=>(await check(async f=>{const r=run(f,['--yes','--public-url','https://wiki.test','--port','8443','--no-rclone','--no-system-setup','--no-swap'],{MOCK_INITIAL:'complete'});assert.equal(r.status,0,r.stdout+r.stderr);const calls=await readFile(f.calls,'utf8');assert(calls.includes('proxy_pass http://127.0.0.1:8443'));assert(!calls.includes('proxy_pass http://127.0.0.1:3000'));})));

test('low disk blocks deployment before configuration or service changes',async ()=>(await check(async f=>{const r=run(f,['--start-only','--yes',...api],{MOCK_INITIAL:'complete',MOCK_DISK_AVAILABLE:'1024'});assert.notEqual(r.status,0);assert.match(r.stderr,/Not enough free disk space/);const calls=await readFile(f.calls,'utf8');assert(!calls.includes('up -d'));assert(!calls.includes('volume rm'));await assert.rejects(lstat(join(f.work,'.env')));})));
test('high filesystem usage blocks startup even when absolute free bytes are sufficient',async ()=>(await check(async f=>{const r=run(f,['--start-only','--yes',...api],{MOCK_INITIAL:'complete',MOCK_DISK_USED:'96%'});assert.notEqual(r.status,0);assert.match(r.stderr,/96% used/);})));
test('font installation is opt-in and runs inside the image with explicit license acceptance',async ()=>(await check(async f=>{const args=['--start-only','--yes','--public-url','https://wiki.test','--no-rclone','--no-system-setup','--no-proxy','--no-swap'];let r=run(f,args,{MOCK_INITIAL:'complete'});assert.equal(r.status,0,r.stderr);assert(!(await readFile(f.calls,'utf8')).includes('install_document_fonts.mjs'));r=run(f,[...args,'--accept-document-fonts-eula'],{MOCK_INITIAL:'complete'});assert.equal(r.status,0,r.stderr);assert((await readFile(f.calls,'utf8')).includes('install_document_fonts.mjs --accept-eula'));})));

test('repeat install retains YourSpace SSO and custom Compose overlays for runtime',async ()=>(await check(async f=>{
 const overrides=['compose.onlyoffice.yaml',join(f.work,'compose.yourspace-sso.yaml')];
 const settings='YOURWIKI_YOURSPACE_ISSUER=https://space.test\nYOURWIKI_DRIVE_TRANSPORT=api\n';
 await writeFile(join(f.work,'.env'),settings+'COMPOSE_FILE="compose.yaml:compose.rclone.yaml:'+overrides.join(':')+'"\n');
 const r=run(f,['--start-only','--yes',...api],{MOCK_INITIAL:'complete'});
 assert.equal(r.status,0,r.stdout+r.stderr);
 const e=await readFile(join(f.work,'.env'),'utf8'),c=await readFile(f.calls,'utf8');
 assert.ok(e.includes('YOURWIKI_YOURSPACE_ISSUER=https://space.test'));
 assert.ok(e.includes('COMPOSE_FILE=compose.yaml:'+overrides.join(':')));
 const flags='-f compose.yaml '+overrides.map(path=>'-f '+path).join(' ');
 assert.ok(c.includes(flags+' up -d web provider conversion'));
 assert.ok(c.includes(flags+' exec -T web'));
})));

test('an invalid existing Compose override leaves .env and running services alone',async ()=>(await check(async f=>{
 const configuration='COMPOSE_FILE=compose.yaml:compose.yourspace-sso.yaml\n';
 await writeFile(join(f.work,'.env'),configuration);
 const docker=join(f.bin,'docker');
 const original=await readFile(docker,'utf8');
 await writeFile(docker,original.replace('exit 0\n', 'case "$*" in *"config --quiet") exit 1;; esac\nexit 0\n'));
 const r=run(f,['--start-only','--yes',...api],{MOCK_INITIAL:'complete'});
 assert.notEqual(r.status,0,r.stdout+r.stderr);
 assert.match(r.stderr,/Compose overrides are invalid/);
 assert.equal(await readFile(join(f.work,'.env'),'utf8'),configuration);
 assert.doesNotMatch(await readFile(f.calls,'utf8'),/up -d|stop rclone/);
})));
