import assert from "node:assert/strict";
import test from "node:test";
import { captureSnapshot, restoreCapture, unavailable } from "../src/client/offline.js";

const data = {
  session: { userId: "a" }, users: [{ id: "a", role: "ADMIN", email: "private" }],
  server: { clipLimit: { on: true, max: 30 }, name: "private" },
  projects: ["active", "archived", "invited", "other"].map(id => ({ id, name: id, desc: "private" })),
  members: [
    { userId: "a", projectId: "active", status: "ACTIVE" },
    { userId: "a", projectId: "archived", status: "ACTIVE", archived: true },
    { userId: "a", projectId: "invited", status: "PENDING" },
    { userId: "b", projectId: "other", status: "ACTIVE" }
  ],
  moods: { a: [{ label: "Happy", color: "#123456" }, { label: "private", hidden: true }], b: [{ label: "private" }] },
  entries: [{ note: "private" }], admin: { data: "private" }, token: "private", media: [{ src: "private" }]
};

test("cache includes only active projects and visible moods for this user", () => {
  const snapshot = captureSnapshot(data);
  assert.ok(!JSON.stringify(snapshot).includes("private"));
  const restored = restoreCapture(JSON.parse(JSON.stringify(snapshot)));
  assert.deepEqual(restored?.projects, [{ id: "active", name: "active" }]);
  assert.deepEqual(restored?.users, [{ id: "a" }]);
  assert.deepEqual(restored?.moods, { a: [{ label: "Happy", color: "#123456" }] });
  assert.deepEqual(restored?.server.clipLimit, data.server.clipLimit);
  assert.equal(captureSnapshot(restored), null);
});
test("no workspace for missing session or malformed cache", () => {
  assert.equal(captureSnapshot({ ...data, session: {} }), null);
  assert.equal(captureSnapshot({ ...data, users: [] }), null);
  for (const value of [null, {}, { version: 2 }, { version: 1, owner: "a", projects: [null], moods: [] }])
    assert.equal(restoreCapture(value), null);
});
test("server outages can use a local workspace, auth errors cannot", () => {
  for (const error of [{ offline: true }, { status: 503 }, new TypeError("network"), { name: "TimeoutError" }])
    assert.equal(unavailable(error), true);
  for (const error of [{ status: 401 }, { status: 403 }, { old: "0.1" }, { status: 404 }])
    assert.equal(unavailable(error), false);
});
