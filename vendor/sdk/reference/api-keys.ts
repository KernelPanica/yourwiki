// Run on Node 24+ after installing @yourworkspace/api-keys.
import { createApiKeyService, type ApiKeyRecord } from "@yourworkspace/api-keys";

// In-memory fixtures for the example. YourSpace reads roles and key records from its database.
const superadmins = new Set(["demo-admin"]);
const records = new Map<string, ApiKeyRecord>();
const operation = "wiki:documents:metadata";
const keys = createApiKeyService({
  prefix: "yse_",
  catalog: { yourwiki: { operations: [operation] } },
  authorizeIssue: actor => superadmins.has(actor),
  authorizeRevoke: actor => superadmins.has(actor),
  ownerEligible: actor => superadmins.has(actor),
  persist: record => { records.set(record.tokenHash, record); },
  findByHash: hash => records.get(hash),
  markRevoked(id, revokedAt) {
    for (const [hash, record] of records) {
      if (record.id === id) {
        records.set(hash, { ...record, revokedAt });
        return true;
      }
    }
    return false;
  },
});

// The actor comes from the authenticated admin session in a real request.
const { token, key } = keys.issue("demo-admin", {
  audience: "yourwiki", operations: [operation], ttlSeconds: 900,
});
// The verifier derives the audience from the authenticated client and the operation from the route.
const request = { audience: "yourwiki", operation };
if (!keys.verify(token, request).active) throw new Error("Issued key should be active");
if (keys.verify(token, { ...request, audience: "yourdash" }).active) throw new Error("Unexpected audience");
keys.revoke("demo-admin", key.id);
if (keys.verify(token, request).active) throw new Error("Revoked key should be inactive");
