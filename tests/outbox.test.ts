import test from "node:test";
import assert from "node:assert/strict";
import { deliver, records, receipt } from "../src/client/outbox.js";

const pending = () => ({ id: "draft", pin: "copy", args: { projectIds: ["a", "b"], note: "Keep me" } });
const entries = ["a", "b"].map(projectId => ({ projectId, mediaId: "m", authorId: "u" }));
test("server receipt must match the owner, media and all projects", () => {
  const row = { ...pending(), mediaId: "m" };
  assert.equal(receipt(entries, "u", row), true);
  assert.equal(receipt(entries, "other", row), false);
  assert.equal(receipt(entries, "u", { ...row, mediaId: "other" }), false);
  assert.throws(() => receipt(entries.slice(1), "u", row), /some projects/);
});

test("checkpoint receipt before deleting staged file, reconcile lost save reply", async () => {
  const steps: string[] = [];
  let persisted;
  const io = {
    owner: "u", write: (item: any) => { persisted = structuredClone(item); steps.push(item.mediaId ? "received" : "session"); },
    upload: async (_: unknown, start: Function) => { start({ uploadId: "session" }); return "m"; },
    release: async () => { steps.push("delete"); },
    save: async () => { steps.push("save"); throw Error("lost response"); },
    bootstrap: async () => ({ entries })
  };
  await assert.rejects(deliver(pending(), io), /lost response/);
  await deliver(persisted, io);
  assert.deepEqual(steps, ["session", "received", "delete", "received", "received", "save"]);
});

test("disconnected drive leaves the temporary copy intact", async () => {
  const row = pending();
  await assert.rejects(deliver(row, { upload: async () => { throw Error("drive disconnected"); } }), /drive disconnected/);
  assert.deepEqual(row, pending());
});

test("expiry reuses completed media or restarts an incomplete transfer", async () => {
  const start = () => ({ ...pending(), session: { uploadId: "expired", mediaId: "m" } });
  const io = {
    upload: async () => { throw Object.assign(Error(), { status: 404 }); },
    write: () => {}, bootstrap: async () => ({ media: [] }),
    release: async () => {}, save: async (args: any) => assert.equal(args.mediaId, "m")
  };
  const row = start();
  await assert.rejects(deliver(row, io), /expired/);
  assert.equal(row.session, null);
  await deliver(start(), { ...io, bootstrap: async () => ({ media: [{ id: "m", status: "READY" }] }) });
});

test("queued metadata stays scoped to the same server and account", () => {
  const key = 'glimpse.outbox.1:["https://home","user"]:draft';
  const storage = { length: 1, key: () => key, getItem: () => JSON.stringify(pending()) };
  assert.deepEqual(records(storage, "https://home", "user"), [pending()]);
  assert.deepEqual(records(storage, "https://home", "other"), []);
  assert.deepEqual(records(storage, "https://other", "user"), []);
});
