import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { randomUUID, createHash } from "node:crypto";
import { buffer } from "node:stream/consumers";
import { fromBuffer } from "../../apps/server/node_modules/yauzl/index.js";
import { ZipFile } from "../../apps/server/node_modules/yazl/index.js";
import {
  openDatabase,
  databaseEngine,
} from "../../apps/server/src/database.ts";
import { BlobStore } from "../../apps/server/src/storage/blobs.ts";
import { DocumentService } from "../../apps/server/src/documents.ts";
import { createSession } from "../../apps/server/src/auth/sessions.ts";
import { buildApp } from "../../apps/server/src/app.ts";

const origin = "https://wiki-fixture.invalid";
const mime = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
};
const digest = (value) => createHash("sha256").update(value).digest("hex");
async function changedOffice(source, format, text) {
  const archive = await new Promise((resolve, reject) =>
    fromBuffer(source, { lazyEntries: true }, (error, value) =>
      error ? reject(error) : resolve(value),
    ),
  );
  const entries = [];
  await new Promise((resolve, reject) => {
    archive.on("error", reject);
    archive.on("end", resolve);
    archive.on("entry", (entry) => {
      archive.openReadStream(entry, async (error, stream) => {
        if (error) return reject(error);
        try {
          entries.push({ name: entry.fileName, bytes: await buffer(stream) });
          archive.readEntry();
        } catch (cause) {
          reject(cause);
        }
      });
    });
    archive.readEntry();
  });
  const name = {
    docx: "word/document.xml",
    xlsx: "xl/worksheets/sheet1.xml",
    pptx: "ppt/slides/slide1.xml",
  }[format];
  const zip = new ZipFile();
  for (const entry of entries) {
    let bytes = entry.bytes;
    if (entry.name === name) {
      let xml = bytes.toString();
      if (format === "docx")
        xml = xml.replace(
          "</w:body>",
          `<w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body>`,
        );
      else if (format === "xlsx")
        xml = xml.replace(
          "<sheetData></sheetData>",
          `<sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>${text}</t></is></c></row></sheetData>`,
        );
      else
        xml = xml.replace(
          "</p:spTree>",
          `<p:sp><p:nvSpPr><p:cNvPr id="2" name="Synthetic text"/><p:cNvSpPr txBox="1"/><p:nvPr/></p:nvSpPr><p:spPr/><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${text}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree>`,
        );
      bytes = Buffer.from(xml);
    }
    zip.addBuffer(bytes, entry.name);
  }
  zip.end();
  return buffer(zip.outputStream);
}

test(
  "ST-13: twenty valid Office files keep stable IDs, ACL and verified bytes through service lifecycle",
  { timeout: 180000 },
  async (t) => {
    const startedAt = new Date().toISOString();
    const root = await mkdtemp(join(tmpdir(), "wiki-office-twenty-")),
      databasePath = join(root, "database.sqlite3");
    let db = await openDatabase(databasePath),
      store = await BlobStore.open(join(root, "blobs")),
      app;
    const engine = databaseEngine();
    const serverVersion =
      engine === "postgres"
        ? (await db.prepare("SELECT version() AS version").get()).version
        : null;
    if (engine === "postgres") assert.match(serverVersion, /^PostgreSQL 16\./);
    const records = [],
      discovery =
        "<wopi-discovery><net-zone><app>" +
        Object.keys(mime)
          .flatMap((format) =>
            ["edit", "view"].map(
              (name) =>
                `<action ext="${format}" name="${name}" urlsrc="https://office-fixture.invalid/hosting/wopi/${format === "xlsx" ? "cell" : format === "pptx" ? "slide" : "word"}/${name}"/>`,
            ),
          )
          .join("") +
        "</app></net-zone></wopi-discovery>";
    const start = async () => {
      app = await buildApp({
        database: db,
        storage: store,
        publicUrl: origin,
        office: {
          engine: "onlyoffice",
          publicUrl: "https://office-fixture.invalid",
          fetch: async () => new Response(discovery),
        },
      });
      if (process.env.WIKI_TWENTY_TRACE) app.addHook("onError",(request,reply,error,done)=>{ console.error("Synthetic Office failure", error.code, error.message, error.stack?.split("\n").slice(1,5).join("\n")); done(); });
      return app;
    };
    t.after(async () => {
      await app?.close();
      await db.close();
      await rm(root, { recursive: true, force: true });
    });
    await db.exec(
      "INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('owner','owner','Owner','!','giga'),('collaborator','collaborator','Collaborator','!','member'),('reader','reader','Reader','!','member'),('denied','denied','Denied','!','member');INSERT INTO groups(id,name) VALUES('office-group','Office group');INSERT INTO memberships VALUES('owner','office-group'),('collaborator','office-group'),('reader','office-group')",
    );
    const accounts = Object.fromEntries(
      await Promise.all(
        ["owner", "collaborator", "reader", "denied"].map(async (id) => [
          id,
          await createSession(db, id),
        ]),
      ),
    );
    await start();
    const request = (user, method, url, payload) =>
      app.inject({
        method,
        url,
        headers: {
          cookie: "yourwiki_v2_session=" + accounts[user].token,
          origin,
          "x-csrf-token": accounts[user].csrf,
        },
        ...(payload === undefined ? {} : { payload }),
      });
    const ok = async (user, method, url, payload, status = 200) => {
      const response = await request(user, method, url, payload);
      assert.equal(
        response.statusCode,
        status,
        `${method} ${url.split("?")[0]}: ${response.body}`,
      );
      return response;
    };
    const folderA = (
      await ok("owner", "POST", "/api/folders", {
        name: "Office input",
        parentId: null,
        groupId: "office-group",
      })
    ).json().id;
    const folderB = (
      await ok("owner", "POST", "/api/folders", {
        name: "Office moved",
        parentId: null,
        groupId: "office-group",
      })
    ).json().id;
    const policy = JSON.stringify({
      owner: { read: true, write: true },
      group: { read: true, write: true },
      everyone: { read: false, write: false },
    });
    for (const folder of [folderA, folderB])
      await db
        .prepare(
          "UPDATE resources SET policy=?,inherit_permissions=0,user_policies=? WHERE id=?",
        )
        .run(
          policy,
          JSON.stringify({ reader: { read: true, write: false } }),
          folder,
        );
    async function publishFixture(documentId) {
      // The preview-rendering engine is the sole simulated publication boundary.
      // The real publish API checks the original and artifact checksums and job lease.
      const row = await db
          .prepare(
            "SELECT d.preview_job_id,j.kind,j.payload,j.attempts,v.digest,v.size FROM documents d JOIN jobs j ON j.id=d.preview_job_id JOIN document_versions v ON v.document_id=d.id AND v.revision=d.local_revision WHERE d.id=?",
          )
          .get(documentId),
        token = randomUUID();
      await db
        .prepare(
          "UPDATE jobs SET state='running',lease_token=?,lease_until=?,attempts=attempts+1 WHERE id=?",
        )
        .run(token, Date.now() + 30000, row.preview_job_id);
      const claim = {
        id: row.preview_job_id,
        kind: row.kind,
        payload: JSON.parse(row.payload),
        token,
        attempts: row.attempts + 1,
        reclaimed: false,
      };
      const manifest = {
        schemaVersion: 1,
        documentId,
        revision: 1,
        sourceDigest: row.digest,
        converterVersion: String(claim.payload.converterVersion),
        kind: "file",
        primary: "original.bin",
        artifacts: [
          {
            digest: row.digest,
            size: row.size,
            name: "original.bin",
            mimeType: "application/octet-stream",
          },
        ],
      };
      assert.equal(
        await new DocumentService(db, store).publish(claim, manifest),
        "published",
      );
    }
    async function open(user, id, readonly = false) {
      return (
        await ok(user, "POST", `/api/documents/${id}/office`, {
          readonly,
          language: "en",
        })
      ).json();
    }
    const fileUrl = (cap) =>
      `/wopi/files/${cap.sessionId}?access_token=${cap.accessToken}`;
    async function put(cap, format, bytes, lock, extra = {}) {
      return app.inject({
        method: "POST",
        url: `/wopi/files/${cap.sessionId}/contents?access_token=${cap.accessToken}`,
        headers: {
          "content-type": mime[format],
          "x-wopi-override": "PUT",
          "x-wopi-lock": lock,
          ...extra,
        },
        payload: bytes,
      });
    }
    async function original(id) {
      return db
        .prepare(
          "SELECT d.local_revision,v.digest,v.size FROM documents d JOIN document_versions v ON v.document_id=d.id AND v.revision=d.local_revision WHERE d.id=?",
        )
        .get(id);
    }
    for (let index = 0; index < 20; index++) {
      const format = Object.keys(mime)[index % 3],
        title = `Synthetic office ${String(index + 1).padStart(2, "0")}.${format}`;
      const id = (
        await ok(
          "owner",
          "POST",
          "/api/office/documents",
          { title, format, parentId: folderA },
          201,
        )
      ).json().documentId;
      assert.ok(id);
      await publishFixture(id);
      const before = await original(id),
        base = await readFile(
          new URL(
            `../../apps/server/src/office/templates/blank.${format}`,
            import.meta.url,
          ),
        );
      assert.equal(before.digest, digest(base));
      assert.equal(
        (await request("denied", "GET", `/api/documents/${id}`)).statusCode,
        404,
      );
      const listing = (
        await ok("denied", "GET", "/api/documents?limit=200")
      ).json();
      assert.equal(JSON.stringify(listing).includes(title), false);
      await ok("owner", "POST", `/api/documents/${id}/visit`, undefined, 204);
      await ok("reader", "POST", `/api/documents/${id}/visit`, undefined, 204);
      const owner = await open("owner", id),
        collaborator = await open("collaborator", id),
        reader = await open("reader", id, true);
      assert.equal(
        owner.sessionId,
        collaborator.sessionId,
        "co-editors share one canonical Office room",
      );
      assert.equal(owner.sessionId, reader.sessionId);
      assert.equal(reader.write, false);
      const info = (await app.inject({ url: fileUrl(reader) })).json();
      assert.equal(info.ReadOnly, true);
      assert.equal(info.UserCanWrite, false);
      const view = await app.inject({
        url: `/wopi/files/${owner.sessionId}/contents?access_token=${owner.accessToken}`,
      });
      assert.equal(view.statusCode, 200);
      assert.equal(digest(view.rawPayload), before.digest);
      const lock = "synthetic-shared-lock-" + index;
      assert.equal(
        (
          await app.inject({
            method: "POST",
            url: fileUrl(owner),
            headers: {
              "content-type": "application/x-www-form-urlencoded",
              "x-wopi-override": "LOCK",
              "x-wopi-lock": lock,
            },
            payload: "",
          })
        ).statusCode,
        200,
      );
      const editOne = await changedOffice(base, format, "Owner edit " + index),
        editTwo = await changedOffice(
          base,
          format,
          "Owner and collaborator edits " + index,
        ),
        recoveryBytes = await changedOffice(
          base,
          format,
          "Recovered shared edits " + index,
        );
      assert.equal(
        (await put(reader, format, editOne, lock)).statusCode,
        403,
        "read-only capability cannot save",
      );
      let response = await put(owner, format, editOne, lock);
      assert.equal(response.statusCode, 200, response.body);
      assert.equal((await original(id)).local_revision, 2);
      response = await put(collaborator, format, editTwo, lock);
      assert.equal(response.statusCode, 200, response.body);
      assert.equal((await original(id)).local_revision, 3);
      assert.equal((await original(id)).digest, digest(editTwo));
      response = await put(collaborator, format, recoveryBytes, lock, {
        "x-cool-wopi-timestamp": "2000-01-01T00:00:00.000Z",
      });
      assert.equal(response.statusCode, 409, response.body);
      const recoveryId = response.json().operationId;
      assert.ok(recoveryId);
      assert.equal((await original(id)).digest, digest(editTwo));
      const recovery = await ok(
        "collaborator",
        "GET",
        `/api/office-recovery/${recoveryId}/contents`,
      );
      assert.equal(digest(recovery.rawPayload), digest(recoveryBytes));
      assert.equal(
        (
          await request(
            "reader",
            "GET",
            `/api/office-recovery/${recoveryId}/contents`,
          )
        ).statusCode,
        404,
      );
      const renamed = "Renamed " + title;
      await ok("owner", "PATCH", `/api/documents/${id}`, {
        title: renamed,
        baseTitle: title,
      });
      await ok("reader", "POST", `/api/documents/${id}/move`, {parentId:folderB,expectedParentId:folderA},403);
      assert.equal((await db.prepare("SELECT parent_id FROM resources WHERE id=?").get(id)).parent_id,folderA);
      await ok("owner", "POST", `/api/documents/${id}/move`, {
        parentId: folderB,
        expectedParentId: folderA,
      });
      const document = (
        await ok("reader", "GET", `/api/documents/${id}`)
      ).json();
      assert.equal(document.id, id);
      assert.equal(document.title, renamed);
      assert.deepEqual(
        document.breadcrumbs.map((b) => b.id),
        [folderB],
      );
      const recent = (await ok("reader", "GET", "/api/recent?limit=200"))
        .json()
        .items.find((item) => item.id === id);
      assert.equal(recent.title, renamed);
      // Reopen the real service/database to prove durable versions and recovery bytes.
      await app.close();
      await db.close();
      db = await openDatabase(databasePath);
      store = await BlobStore.open(join(root, "blobs"));
      await start();
      assert.equal((await original(id)).digest, digest(editTwo));
      assert.equal(
        digest(
          (
            await ok(
              "collaborator",
              "GET",
              `/api/office-recovery/${recoveryId}/contents`,
            )
          ).rawPayload,
        ),
        digest(recoveryBytes),
      );
      response = await put(collaborator, format, recoveryBytes, lock);
      assert.equal(response.statusCode, 200, response.body);
      assert.equal((await original(id)).local_revision, 4);
      assert.equal((await original(id)).digest, digest(recoveryBytes));
      await ok(
        "collaborator",
        "POST",
        `/api/office-recovery/${recoveryId}/discard`,
        undefined,
        204,
      );
      const confirmation = (
        await ok("owner", "GET", `/api/admin/trash/confirmation/resource/${id}`)
      ).json();
      const trash = (
        await ok("owner", "POST", `/api/admin/trash/objects/resource/${id}`, {
          confirmation: confirmation.confirmation,
        })
      ).json();
      assert.equal(
        (await request("reader", "GET", `/api/documents/${id}`)).statusCode,
        404,
      );
      await ok("owner", "POST", `/api/admin/trash/entries/${trash.id}/restore`);
      assert.equal(
        (await ok("reader", "GET", `/api/documents/${id}`)).json().id,
        id,
      );
      assert.equal((await original(id)).digest, digest(recoveryBytes));
      const acl = (
        await ok("owner", "GET", `/api/admin/resources/${id}/acl`)
      ).json();
      await ok("owner", "PUT", `/api/admin/resources/${id}/acl`, {
        baseEpoch: acl.baseEpoch,
        inheritPermissions: false,
        exportDisabled: false,
        policy: JSON.parse(policy),
        groupPolicies: {},
        userPolicies: { reader: { read: false, write: false } },
      });
      assert.equal(
        (await request("reader", "GET", `/api/documents/${id}`)).statusCode,
        404,
      );
      assert.equal(
        (await ok("reader", "GET", "/api/recent?limit=200"))
          .json()
          .items.some((item) => item.id === id),
        false,
        "recent visits never retain permission after revocation",
      );
      const deniedInfo = await app.inject({ url: fileUrl(reader) });
      assert.equal(deniedInfo.statusCode, 403);
      assert.equal(deniedInfo.body.includes(renamed), false);
      const updatedAcl = (
        await ok("owner", "GET", `/api/admin/resources/${id}/acl`)
      ).json();
      await ok("owner", "PUT", `/api/admin/resources/${id}/acl`, {
        baseEpoch: updatedAcl.baseEpoch,
        inheritPermissions: true,
        exportDisabled: false,
        policy: JSON.parse(policy),
        groupPolicies: {},
        userPolicies: {},
      });
      const versions = await db
        .prepare(
          "SELECT digest,size FROM document_versions WHERE document_id=? ORDER BY revision",
        )
        .all(id);
      assert.equal(versions.length, 4);
      for (const ref of versions) assert.equal(await store.verify(ref), true);
      records.push({
        index: index + 1,
        format,
        id,
        revisions: 4,
        sourceSha256: before.digest,
        finalSha256: digest(recoveryBytes),
        checks: [
          "create",
          "read",
          "acl",
          "shared-room",
          "two-author-saves",
          "conflict",
          "recovery",
          "service-restart",
          "rename",
          "move",
          "recent",
          "path",
          "trash",
          "restore",
          "all-version-checksums",
          "revocation-rechecks-recent-and-office",
        ],
      });
    }
    assert.equal(new Set(records.map((record) => record.id)).size, 20);
    assert.equal(
      (await db.prepare("SELECT count(*) AS n FROM documents").get()).n,
      20,
    );
    const report = {
      status: "passed",
      engine,
      serverVersion,
      startedAt,
      finishedAt: new Date().toISOString(),
      documents: records.length,
      formats: { docx: 7, xlsx: 7, pptx: 6 },
      records,
      limits: [
        "OnlyOffice engine/browser is not running; discovery response and preview-render output are synthetic.",
        "Two participant capabilities and real WOPI saves are exercised, not live visual co-editing or CRDT merging.",
        "Restart is service/database reopen in one test process, not an OS crash.",
        "Real sandboxed validator/preparation, ACL, save journal, recovery and blob checksums are used.",
      ],
    };
    if (process.env.WIKI_TWENTY_REPORT)
      await writeFile(
        process.env.WIKI_TWENTY_REPORT,
        JSON.stringify(report, null, 2) + "\n",
        { mode: 0o600 },
      );
    console.log(
      "ST-13:20 valid Office documents passed real Wiki HTTP/WOPI lifecycle; synthetic editor/discovery and preview boundary, actual sandboxed validation.",
    );
  },
);
