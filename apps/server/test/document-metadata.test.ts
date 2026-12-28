import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { openDatabase } from "../src/database.ts";
import { BlobStore } from "../src/storage/blobs.ts";
import { DocumentService } from "../src/documents.ts";
import { createSession } from "../src/auth/sessions.ts";
import { buildApp } from "../src/app.ts";

test("bounded metadata preserves order and enforces source admission and read ACL without document get", async (t) => {
  const root = await mkdtemp("/tmp/wiki-metadata-test-");
  const db = await openDatabase(":memory:");
  const storage = await BlobStore.open(root);
  await db.exec(`INSERT INTO users(id,username,display_name,password_hash) VALUES
    ('owner','owner','Owner','!'),('reader','reader','Reader','!');
    INSERT INTO groups(id,name) VALUES('team','Team'),('private','Private');
    INSERT INTO memberships VALUES('owner','team'),('reader','team'),('owner','private');`);
  const service = new DocumentService(db, storage);
  async function create(groupId: string, published = true) {
    const doc = await service.create(
      {
        localOnly: true,
        userId: "owner",
        groupId,
        parentId: null,
        title: "Synthetic.md",
        format: "md",
      },
      (async function* () {
        yield Buffer.from("# Synthetic");
      })(),
    );
    if (published)
      await db
        .prepare("UPDATE documents SET published_revision=1 WHERE id=?")
        .run(doc.documentId);
    return doc.documentId;
  }
  const first = await create("team"),
    second = await create("team");
  const denied = await create("private"),
    draft = await create("team", false),
    trashed = await create("team");
  await db.prepare("UPDATE resources SET trashed=1 WHERE id=?").run(trashed);
  const app = await buildApp({
    database: db,
    storage,
    publicUrl: "https://wiki.example.test",
  });
  t.after(async () => {
    await app.close();
    await db.close();
    await rm(root, { recursive: true, force: true });
  });
  const session = await createSession(db, "reader");
  const headers = { cookie: "yourwiki_v2_session=" + session.token };
  const original = DocumentService.prototype.getAvailable;
  DocumentService.prototype.getAvailable = async () => {
    throw Error("Per-document get must not be used");
  };
  t.after(() => {
    DocumentService.prototype.getAvailable = original;
  });
  const url = (ids: unknown) =>
    "/api/document-metadata?ids=" + encodeURIComponent(JSON.stringify(ids));
  const result = await app.inject({
    url: url([second, denied, "missing", draft, trashed, first, second]),
    headers,
  });
  assert.equal(result.statusCode, 200);
  assert.deepEqual(
    result.json().items.map((item: { id: string }) => item.id),
    [second, first],
  );
  assert.deepEqual(Object.keys(result.json().items[0]).sort(), [
    "format",
    "id",
    "title",
  ]);
  assert.equal((await app.inject({ url: url([first]) })).statusCode, 401);
  for (const ids of [
    null,
    [null],
    Array(101).fill(first),
    ["x".repeat(129)],
    Array(60).fill("я".repeat(128)),
  ]) {
    assert.equal(
      (await app.inject({ url: url(ids), headers })).statusCode,
      400,
    );
  }
});
