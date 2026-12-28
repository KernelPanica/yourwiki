import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  openDatabase,
  databaseEngine,
} from "../../apps/server/src/database.ts";
import { BlobStore } from "../../apps/server/src/storage/blobs.ts";
import { DocumentService } from "../../apps/server/src/documents.ts";
import { RecentDocuments } from "../../apps/server/src/recent.ts";
test(
  "PG recent visits save/read/reopen and retain exactly the latest 200 without SQLite negative LIMIT",
  { skip: databaseEngine() !== "postgres" },
  async (t) => {
    const root = await mkdtemp(join(tmpdir(), "wiki-recent-pg-"));
    let db = await openDatabase(join(root, "unused.sqlite3"));
    t.after(async () => {
      await db.close();
      await rm(root, { recursive: true, force: true });
    });
    const store = await BlobStore.open(join(root, "blobs"));
    await db.exec(
      "INSERT INTO users(id,username,display_name,password_hash,admin_role) VALUES('recent-owner','recent-owner','Synthetic','!','member'),('recent-denied','recent-denied','Denied','!','member'); INSERT INTO groups(id,name) VALUES('recent-group','Synthetic'); INSERT INTO memberships VALUES('recent-owner','recent-group')",
    );
    await db.transaction(async () => {
      for (let i = 1; i <= 201; i++) {
        const id = "recent-" + i;
        await db
          .prepare(
            "INSERT INTO resources(id,kind,owner_id,group_id,inherit_permissions,policy) VALUES(?,'document','recent-owner','recent-group',0,?)",
          )
          .run(
            id,
            JSON.stringify({
              owner: { read: true, write: true },
              group: { read: false, write: false },
              everyone: { read: false, write: false },
            }),
          );
        await db
          .prepare(
            "INSERT INTO documents(id,title,format,local_revision,published_revision,created_at) VALUES(?,?,'docx',1,1,1)",
          )
          .run(id, "Synthetic " + i);
        await db
          .prepare(
            "INSERT INTO document_versions(document_id,revision,digest,size,author_id,created_at) VALUES(?,1,?,0,'recent-owner',1)",
          )
          .run(id, "0".repeat(64));
        await db
          .prepare(
            "INSERT INTO previews(document_id,revision,manifest_digest,converter_version,created_at) VALUES(?,1,?,'synthetic',1)",
          )
          .run(id, "0".repeat(64));
      }
    })();
    await db
      .prepare(
        "INSERT INTO document_visits VALUES('recent-owner','recent-1',1)",
      )
      .run();
    await assert.rejects(
      db
        .prepare(
          "DELETE FROM document_visits WHERE user_id=? AND document_id IN (SELECT document_id FROM document_visits WHERE user_id=? ORDER BY opened_at DESC,document_id DESC LIMIT -1 OFFSET 200)",
        )
        .run("recent-owner", "recent-owner"),
      (error) => error.postgresCode === "2201W" || error.code === "2201W",
    );
    const recent = () =>
      new RecentDocuments(db, new DocumentService(db, store), {
        clock: () => 1000,
      });
    for (let i = 1; i <= 201; i++)
      await recent().record("recent-owner", "recent-" + i);
    assert.equal(
      (
        await db
          .prepare(
            "SELECT count(*) AS n FROM document_visits WHERE user_id='recent-owner'",
          )
          .get()
      ).n,
      200,
    );
    assert.equal(
      await db
        .prepare("SELECT 1 FROM document_visits WHERE document_id='recent-1'")
        .get(),
      undefined,
    );
    let page = await recent().list("recent-owner", { limit: 2 });
    assert.deepEqual(
      page.items.map((x) => x.id),
      ["recent-201", "recent-200"],
    );
    const next = await recent().list("recent-owner", {
      limit: 2,
      after: page.nextCursor,
    });
    assert.deepEqual(
      next.items.map((x) => x.id),
      ["recent-199", "recent-198"],
    );
    await recent().record("recent-owner", "recent-1");
    await db.close();
    db = await openDatabase(join(root, "unused.sqlite3"));
    page = await recent().list("recent-owner", { limit: 2 });
    assert.deepEqual(
      page.items.map((x) => x.id),
      ["recent-1", "recent-201"],
    );
    assert.equal(
      (
        await db
          .prepare(
            "SELECT count(*) AS n FROM document_visits WHERE user_id='recent-owner'",
          )
          .get()
      ).n,
      200,
    );
    assert.deepEqual((await recent().list("recent-denied")).items, []);
    await assert.rejects(
      recent().record("recent-denied", "recent-1"),
      (error) => error.code === "NOT_FOUND",
    );
    for (const limit of [0, 201])
      await assert.rejects(
        recent().list("recent-owner", { limit }),
        (error) => error.code === "INVALID_REQUEST",
      );
  },
);
