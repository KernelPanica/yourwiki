import assert from "node:assert/strict";
import { appliedPrefix, checksumMigrations } from "@yourworkspace/postgres";

const shipped = checksumMigrations(["CREATE TABLE sample(id integer)", "ALTER TABLE sample ADD COLUMN label text"]);
// In a migration transaction, load applied rows in version order under the database lock.
const applied = [{ version: shipped[0].version, checksum: shipped[0].checksum }];
const pending = shipped.slice(appliedPrefix(shipped, applied));
assert.equal(pending.length, 1);
assert.equal(pending[0].sql, shipped[1].sql);
assert.throws(() => appliedPrefix(shipped, [{ ...applied[0], checksum: "unexpected" }]));
