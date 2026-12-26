import assert from "node:assert/strict";
import { createWorkspaceClient } from "@yourworkspace/client";

// Replace the fixture with the installation's transport. For the browser default,
// omit transport and use the application's existing CSRF token supplier.
const client = createWorkspaceClient({
  csrf: () => "local-example",
  transport: async (path, init) => {
    assert.equal(new Headers(init.headers).get("X-CSRF-Token"), "local-example");
    assert.equal(path, "/api/v1/profile");
    return Response.json({ name: JSON.parse(init.body).name });
  },
});
const response = await client.request("/api/v1/profile", {
  method: "PATCH",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({ name: "Анна" }),
});
assert.deepEqual(await response.json(), { name: "Анна" });
