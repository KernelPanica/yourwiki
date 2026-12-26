import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { join } from 'node:path';
import { openDatabase, documentSaveTransaction, transaction, databaseEngine } from '../src/database.ts';
import { BlobStore } from '../src/storage/blobs.ts';
import { DirectWriteIntents } from '../src/direct-write-intents.ts';
import { DocumentService } from '../src/documents.ts';
import { HistoryCatalogue } from '../src/history-catalogue.ts';
const bytes = (text: string) =>
  (async function* () {
    yield Buffer.from(text);
  })();

test(
  'direct write interruption, unavailable recovery DB, committed detection, and ordering',
  { timeout: 30000 },
  async (t) => {
    const root = await mkdtemp('/tmp/wiki-direct-intent-'),
      db = await openDatabase(':memory:'),
      store = await BlobStore.open(root);
    t.after(async () => {
      await db.close();
      await rm(root, { recursive: true, force: true });
    });
    const owner = randomUUID(),
      group = randomUUID(),
      documentId = randomUUID();
    await db
      .prepare("INSERT INTO users(id,username,display_name,password_hash) VALUES(?,?,'Synthetic','!')")
      .run(owner, owner);
    await db.prepare('INSERT INTO groups(id,name) VALUES(?,?)').run(group, group);
    await db.prepare('INSERT INTO memberships VALUES(?,?)').run(owner, group);
    const journal = new DirectWriteIntents(db, store),
      service = new DocumentService(db, store);
    const create = {
      localOnly: true,
      userId: owner,
      groupId: group,
      parentId: null,
      title: 'Synthetic.md',
      format: 'md',
    };
    // Simulate process death at the first durable-byte boundary, before adoption/DB commit.
    const pending = await journal.begin(create.userId, 'interrupted-document', 1);
    const blob = await pending.staging.put(bytes('interrupted'), { maxBytes: 100 });
    assert.equal(await store.verify(blob), false);
    const restarted = new DirectWriteIntents(db, await BlobStore.open(root));
    assert.equal(await restarted.reconcile(), 0);
    assert.equal(
      await db.prepare('SELECT id FROM recovery_copies WHERE id=?').get(pending.intent.id),
      undefined,
    );
    pending.release();
    assert.equal(await restarted.reconcile(), 1);
    assert.equal(await store.verify(blob), true);
    assert.equal(await restarted.reconcile(), 0);
    assert.equal(await pending.staging.readIntent(), null);
    assert.equal(await pending.staging.verify(blob), true);
    assert.equal(
      (await db.prepare('SELECT COUNT(*) AS n FROM recovery_copies WHERE id=?').get(pending.intent.id)).n,
      1,
    );
    // Kill an independent process after durable receipt of complete bytes, before adoption.
    const child = spawn(
      process.execPath,
      [
        '--input-type=module',
        '-e',
        `
   import {BlobStore} from ${JSON.stringify(new URL('../src/storage/blobs.ts', import.meta.url).href)};
   import {DirectWriteIntents} from ${JSON.stringify(new URL('../src/direct-write-intents.ts', import.meta.url).href)};
   const store=await BlobStore.open(process.argv[1]);
   const operation=await new DirectWriteIntents(null,store).begin(process.argv[2],'killed-document',1);
   const blob=await operation.staging.put((async function*(){yield Buffer.from('killed');})(),{maxBytes:100});
   process.stdout.write(JSON.stringify({id:operation.intent.id,blob})+'\\n');
   setTimeout(()=>{operation.release();process.exit(2);},15000);
   process.on('SIGTERM',()=>{operation.release();process.exit();});
 `,
        root,
        owner,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'] },
    );
    t.after(() => {
      child.kill();
    });
    let line = '';
    for await (const chunk of child.stdout) {
      line += chunk;
      if (line.includes('\n')) break;
    }
    const killed = JSON.parse(line);
    assert.equal(child.exitCode, null);
    assert.equal(child.signalCode, null);
    await restarted.reconcile();
    assert.equal(await db.prepare('SELECT id FROM recovery_copies WHERE id=?').get(killed.id), undefined);
    const stopped = once(child, 'exit');
    assert.ok(child.kill('SIGKILL'));
    assert.deepEqual(await stopped, [null, 'SIGKILL']);
    await restarted.reconcile();
    assert.ok(await db.prepare('SELECT id FROM recovery_copies WHERE id=?').get(killed.id));
    assert.equal(await store.verify(killed.blob), true);
    // Recovery DB also unavailable: retain stable recovery handle on disk, retry after restart.
    const outage = await journal.begin(create.userId, 'outage-document', 1),
      payload = await outage.staging.put(bytes('outage'), { maxBytes: 100 });
    await store.adopt(outage.staging, payload);
    const original = db.prepare;
    db.prepare = () => {
      throw Error('synthetic DB outage');
    };
    try {
      await assert.rejects(
        journal.failed(outage.intent, payload, Error('commit failed')),
        (error) => (error as { recoveryId?: string }).recoveryId === outage.intent.id,
      );
    } finally {
      db.prepare = original;
      outage.release();
    }
    await restarted.reconcile();
    assert.ok(await db.prepare('SELECT id FROM recovery_copies WHERE id=?').get(outage.intent.id));
    // Exercise the real direct-create catch path when both commit and DB recovery fail.
    const originalCommit = service.commitPreparedCreate;
    service.commitPreparedCreate = async () => {
      db.prepare = () => {
        throw Error('synthetic unavailable DB');
      };
      throw Error('synthetic interrupted commit');
    };
    let failedId: string | null = null;
    try {
      await assert.rejects(service.create(create, bytes('direct-create-outage')), (error) => {
        failedId = (error as { recoveryId: string }).recoveryId;
        return Boolean(failedId);
      });
    } finally {
      db.prepare = original;
      service.commitPreparedCreate = originalCommit;
    }
    await restarted.reconcile();
    assert.ok(await db.prepare('SELECT id FROM recovery_copies WHERE id=?').get(failedId));
    // Commit succeeded but process died before removing namespace: no spurious recovery.
    const committed = await journal.begin(create.userId, documentId, 1),
      accepted = await committed.staging.put(bytes('accepted'), { maxBytes: 100 });
    await store.adopt(committed.staging, accepted);
    await service.commitPreparedCreate(create, accepted, documentId);
    committed.release();
    await restarted.reconcile();
    assert.equal(
      await db.prepare('SELECT id FROM recovery_copies WHERE id=?').get(committed.intent.id),
      undefined,
    );
    // Exercise the real import repository. Both engines must return the primary
    // key that the import map and metadata will reference.
    const importId = randomUUID();
    await db
      .prepare(
        "INSERT INTO history_imports(id,author_id,document_id,source_key,archive_digest,archive_size,namespace_id,state,reserved_bytes,created_at,updated_at) VALUES(?,?,?,'synthetic',?,?,?,'receiving',0,1,1)",
      )
      .run(importId, owner, documentId, accepted.digest, accepted.size, randomUUID());
    const metadata = JSON.stringify({
      kind: 'document',
      file_format: 'md',
      title: 'Synthetic.md',
      author: null,
      sha256: accepted.digest,
      state_reference: 'v1',
      revision: 1,
      saved_at: '2026-01-01T00:00:00Z',
    });
    const id = await new HistoryCatalogue(db).stageImportEntry({
      importId,
      generation: 1,
      ordinal: 0,
      metadata,
      blob: accepted,
    });
    assert.ok(Number.isSafeInteger(id) && id > 0);
    const record = await db
      .prepare(
        'SELECT i.entry_id,m.metadata_json FROM history_import_entries i JOIN history_legacy_metadata m ON m.entry_id=i.entry_id WHERE i.import_id=? AND i.ordinal=0',
      )
      .get(importId);
    assert.equal(record.entry_id, id);
    assert.equal(record.metadata_json, metadata);

    // Two same-base saves converge on one accepted revision and one retained conflict.
    const results = await Promise.allSettled([
      service.save({ userId: create.userId, documentId: documentId, baseRevision: 1 }, bytes('a')),
      service.save({ userId: create.userId, documentId: documentId, baseRevision: 1 }, bytes('b')),
    ]);
    assert.equal(results.filter((r) => r.status === 'fulfilled').length, 1);
    assert.equal(results.filter((r) => r.status === 'rejected').length, 1);
    assert.equal(
      (await db.prepare('SELECT local_revision FROM documents WHERE id=?').get(documentId)).local_revision,
      2,
    );
    // Hold A. Independent B may enter on PG; same A and broad catalog writer must wait.
    let release!: () => void, entered!: () => void;
    const held = new Promise<void>((r) => (release = r)),
      ready = new Promise<void>((r) => (entered = r));
    const other = await service.create(create, bytes('independent source'));
    const preparedA = await store.put(bytes('A version'), { maxBytes: 100 }),
      preparedB = await store.put(bytes('B version'), { maxBytes: 100 });
    const first = documentSaveTransaction(db, documentId, async () => {
      await service.commitPreparedSave({ userId: owner, documentId, baseRevision: 2 }, preparedA);
      entered();
      await held;
    });
    await ready;
    let independent = false,
      same = false,
      broad = false;
    const second = documentSaveTransaction(db, other.documentId, async () => {
      await service.commitPreparedSave(
        { userId: owner, documentId: other.documentId, baseRevision: 1 },
        preparedB,
      );
      independent = true;
    });
    if (databaseEngine() === 'postgres') {
      try {
        await Promise.race([
          second,
          new Promise((_, reject) => {
            const timer = setTimeout(() => reject(Error('Independent save did not overlap')), 2000);
            timer.unref();
          }),
        ]);
      } catch (error) {
        release();
        await first;
        throw error;
      }
    }
    const third = documentSaveTransaction(db, documentId, async () => {
      assert.equal(
        (await db.prepare('SELECT local_revision FROM documents WHERE id=?').get(documentId)).local_revision,
        3,
      );
      same = true;
    });
    const fourth = transaction(db, async () => {
      await db.prepare('UPDATE groups SET name=? WHERE id=?').run(group, group);
      broad = true;
    });
    try {
      await new Promise((r) => setTimeout(r, 150));
      assert.equal(independent, databaseEngine() === 'postgres');
      assert.equal(same, false);
      assert.equal(broad, false);
    } finally {
      release();
      await Promise.all([first, second, third, fourth]);
    }
    assert.ok(same && broad && independent);
    assert.equal(
      (await db.prepare('SELECT local_revision FROM documents WHERE id=?').get(other.documentId))
        .local_revision,
      2,
    );
    // An incomplete staging file is retained, never guessed to be a complete upload.
    const partial = await journal.begin(owner, 'partial-document', 1),
      partialPath = join(root, 'uploads', partial.intent.id, 'staging', 'interrupted.part');
    await writeFile(partialPath, 'partial');
    partial.release();
    await restarted.reconcile();
    assert.equal(await readFile(partialPath, 'utf8'), 'partial');
    assert.equal(
      await db.prepare('SELECT id FROM recovery_copies WHERE id=?').get(partial.intent.id),
      undefined,
    );
    // Corrupt complete bytes must block recovery, preserve the namespace and create no DB pointer.
    const corrupt = await journal.begin(owner, 'corrupt-document', 1),
      bad = await corrupt.staging.put(bytes('good'), { maxBytes: 100 });
    await writeFile(await corrupt.staging.localFile(bad.digest), 'bad!');
    corrupt.release();
    await assert.rejects(restarted.reconcile(), /INVALID_DIRECT_WRITE_PAYLOAD/);
    assert.ok(await store.existingUploadStore(corrupt.intent.id));
    assert.equal(
      await db.prepare('SELECT id FROM recovery_copies WHERE id=?').get(corrupt.intent.id),
      undefined,
    );
    console.info(
      'PROOF: actual source-version writes overlap on independent documents; same-resource and catalog writers ordered; SIGKILL and corrupt content checked.',
    );
    console.info(
      'PROOF: durable intent restart, recovery DB outage, idempotency, same-version conflict, independent document overlap and catalog barrier verified for ' +
        databaseEngine(),
    );
  },
);
