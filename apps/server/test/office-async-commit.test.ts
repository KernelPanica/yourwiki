import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer } from "node:stream/consumers";
import { openDatabase } from "../src/database.ts";
import { BlobStore } from "../src/storage/blobs.ts";
import { DocumentService } from "../src/documents.ts";
import { createSession } from "../src/auth/sessions.ts";
import { OfficeSessions } from "../src/office/sessions.ts";
import { OfficeIngress } from "../src/office/ingress.ts";
const bytes = (text: string) =>
  (async function* () {
    yield Buffer.from(text);
  })();
for (const mode of ["success", "throw", "expired"] as const)
  test(`Office async commit ${mode} stays atomic and preserves recovery`, async (t) => {
    const root = await mkdtemp(join(tmpdir(), "wiki-async-commit-")),
      db = await openDatabase(":memory:"),
      store = await BlobStore.open(root);
    let now = Date.now();
    await db.exec(
      "INSERT INTO users(id,username,display_name,password_hash) VALUES('u','u','User','!');INSERT INTO groups(id,name) VALUES('g','Group');INSERT INTO memberships VALUES('u','g')",
    );
    const created = await new DocumentService(db, store).create(
      {
        localOnly: true,
        userId: "u",
        title: "Async.md",
        format: "md",
        parentId: null,
        groupId: "g",
      },
      bytes("old"),
    );
    const browser = await createSession(db, "u"),
      sessions = new OfficeSessions(db, { clock: () => now }),
      opened = await sessions.open(browser.token, created.documentId);
    await sessions.lock(opened.sessionId, opened.token, "LOCK", "held-lock");
    const ingress = new OfficeIngress(db, store, { clock: () => now });
    t.after(async () => {
      await ingress.close();
      await db.close();
      await rm(root, { recursive: true, force: true });
    });
    const received = await ingress.receive(
      {
        sessionId: opened.sessionId,
        token: opened.token,
        lock: "held-lock",
        declaredSize: 5,
      },
      bytes("draft"),
    );
    const work = ingress.withPrepared(
      {
        id: received.id,
        leaseToken: received.leaseToken,
        sessionId: opened.sessionId,
        token: opened.token,
      },
      async (context) =>
        context.commit(async () => {
          await Promise.resolve();
          await db
            .prepare(
              "INSERT INTO events(kind,document_id,payload,created_at) VALUES('test.async.commit',?,'{}',?)",
            )
            .run(created.documentId, now);
          if (mode === "throw") throw new Error("injected failure");
          if (mode === "expired") now += 31000;
          return { saved: true };
        }),
    );
    if (mode === "success") assert.deepEqual(await work, { saved: true });
    else
      await assert.rejects(
        work,
        mode === "throw" ? /injected failure/ : /OFFICE_WRITE_LEASE_LOST/,
      );
    const count = (await db
      .prepare(
        "SELECT count(*) AS n FROM events WHERE kind='test.async.commit'",
      )
      .get()) as { n: number };
    assert.equal(count.n, mode === "success" ? 1 : 0);
    const state = await ingress.status("u", received.id);
    assert.equal(state.state, mode === "success" ? "committed" : "prepared");
    assert.equal(
      (
        await buffer(
          await (
            await ingress.payloadStore("u", received.id)
          ).read(state.blob!.digest),
        )
      ).toString(),
      "draft",
    );
  });
