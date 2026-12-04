#!/bin/sh
set -eu
[ "$#" -gt 0 ] || { echo "Pass at least one Wiki image" >&2; exit 1; }
for tag in "$@"; do
docker run --rm --network none --entrypoint node "$tag" --input-type=module -e '
import assert from "node:assert/strict";
import fs from "node:fs";
import {execFileSync} from "node:child_process";
const j=p=>JSON.parse(fs.readFileSync(p));
const p=j("apps/server/src/storage-installation.json"), a=j("installation-appearance.json");
assert.deepEqual(p.providers,j("apps/web/dist/storage-profile.json"));
assert.deepEqual(p.providers,fs.readdirSync("apps/server/src/providers/drivers").map(x=>x.replace(".ts","")).sort());
assert.equal(fs.existsSync("/usr/bin/rclone"),p.driveTransport==="rclone");
assert.equal(fs.existsSync("apps/server/src/rclone/manager-main.ts"),p.driveTransport==="rclone");
assert.equal(fs.existsSync("apps/server/src/providers/google-connect.ts"),p.providers.includes("google"));
assert.equal(fs.existsSync("/opt/yourwiki-network"),p.providers.some(q=>["smb","sftp"].includes(q)));
if (p.driveTransport==="rclone") {
 const help=execFileSync("/usr/bin/rclone",["help","backends"],{encoding:"utf8"});
 const names=[...help.matchAll(/^  (\S+)\s{2,}\S/gm)].map(match=>match[1]).sort();
 assert.deepEqual(names,["drive","local"]);
}
if (fs.existsSync("/opt/yourwiki-network")) {
 const packages=JSON.parse(execFileSync("/opt/yourwiki-network/bin/python",["-I","-c","import json,importlib.util; print(json.dumps({n:bool(importlib.util.find_spec(n)) for n in [\"paramiko\",\"smbclient\"]}))"],{encoding:"utf8"}));
 assert.equal(packages.paramiko,p.providers.includes("sftp"));
 assert.equal(packages.smbclient,p.providers.includes("smb"));
}
await import("./apps/server/src/configured-app.ts");
console.log(JSON.stringify({profile:p,appearance:a}));
'
done
