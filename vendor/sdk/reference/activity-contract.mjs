import assert from "node:assert/strict";
import { activityHeader, activityVersion, activityPageLimit, readActivityVersion, isWorkCategory } from "@yourworkspace/client/activity";

// Pass these headers on the backend's delegated read. A v1 endpoint may ignore them.
const headers = { [activityHeader]: String(activityVersion) };
assert.equal(headers["X-YourWorkspace-Activity"], "2");
assert.equal(readActivityVersion(undefined), 1);
assert.equal(readActivityVersion(2), 2);
assert.throws(() => readActivityVersion(3));
assert.equal(isWorkCategory("task"), true);
assert.equal(isWorkCategory("excluded"), true);
assert.equal(isWorkCategory("absence"), false); // Reserved for the built-in type.
assert.equal(activityPageLimit(1, undefined), 20);
assert.equal(activityPageLimit(2, 100), 100);
