import { test } from "node:test";
import assert from "node:assert/strict";
import { entryMedia, coverOf, clipOf } from "../src/client/sel.js";

const video = { id: "v", thumb: "default.jpg", src: "video.mp4", clipStart: 1, clipEnd: 2 };
const a = { id: "a", projectId: "p", mediaId: "v", thumb: "a.jpg", createdAt: 1 };
const b = { id: "b", projectId: "q", mediaId: "v", thumb: "b.jpg", createdAt: 2, trim: { start: 4, end: 6 } };
const db = { projects: [{ id: "p", cover: "v" }, { id: "q" }], media: [video], entries: [a,b] };

test("one video has independent project thumbnails and playback trims", () => {
  assert.equal(clipOf(db, a).m.thumb, "a.jpg");
  assert.equal(clipOf(db, b).m.thumb, "b.jpg");
  assert.equal(clipOf(db, b).start, 4);
  assert.equal(clipOf(db, a).start, 1);
  assert.equal(entryMedia(db, a).src, entryMedia(db, b).src);
  assert.equal(video.thumb, "default.jpg");
});

test("manual and automatic covers resolve entries in their own project", () => {
  assert.equal(coverOf(db, "p")?.thumb, "a.jpg");
  assert.equal(coverOf(db, "q")?.thumb, "b.jpg");
  assert.equal(coverOf({ ...db, entries: [b] }, "p"), null);
});

test("missing project frame never borrows another poster, old responses still work", () => {
  assert.equal(entryMedia(db, { ...a, thumb: null }).thumb, null);
  assert.equal(entryMedia(db, { mediaId: "v" }).thumb, "default.jpg");
});
