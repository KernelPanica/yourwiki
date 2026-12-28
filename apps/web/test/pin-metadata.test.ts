import { test } from "node:test";
import assert from "node:assert/strict";
import { metadataBatches } from "../src/pin-metadata.ts";

test("pin metadata batches preserve order and cap count and encoded request size", () => {
  for (const length of [36, 128]) {
    const ids = Array.from({ length: 201 }, (_, index) =>
      String(index).padEnd(length, "я"),
    );
    const batches = metadataBatches([...ids, ids[0]!]);
    assert.deepEqual(batches.flat(), ids);
    for (const batch of batches) {
      assert.ok(batch.length <= 100);
      assert.ok(encodeURIComponent(JSON.stringify(batch)).length <= 6000);
    }
  }
  assert.deepEqual(metadataBatches([]), []);
});
