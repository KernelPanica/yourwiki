import { test } from "node:test";
import assert from "node:assert/strict";
import { taskDocumentHref } from "../src/document-actions.ts";

test("Task handoff uses only canonical document URL, configured prefix and safe protocols", () => {
  const target = new URL(
    taskDocumentHref(
      "https://task.example.test/team/?old=1#fragment",
      "https://wiki.example.test",
      "doc/id",
    )!,
  );
  assert.equal(target.pathname, "/team/link-document");
  assert.equal(target.hash, "");
  assert.deepEqual([...target.searchParams.keys()], ["url"]);
  assert.equal(
    target.searchParams.get("url"),
    "https://wiki.example.test/documents/doc%2Fid",
  );
  assert.equal(
    taskDocumentHref("javascript:alert(1)", "https://wiki.example.test", "x"),
    null,
  );
  assert.equal(
    taskDocumentHref(
      "https://user:pass@task.example.test",
      "https://wiki.example.test",
      "x",
    ),
    null,
  );
  assert.equal(
    taskDocumentHref(
      "http://task.example.test",
      "https://wiki.example.test",
      "x",
    ),
    null,
  );
  assert.ok(
    taskDocumentHref(
      "http://127.0.0.1:43189/task/",
      "http://127.0.0.1:43189",
      "x",
    ),
  );
});
