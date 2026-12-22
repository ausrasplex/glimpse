import test from "node:test";
import assert from "node:assert/strict";
import { nativeTrim } from "../src/client/nativeTrim";

const clip = { start: 322, length: 20, duration: 642, muted: true };
test("native selection keeps precise times and sound", () => {
  assert.deepEqual(nativeTrim(clip, 100), { action: "confirm", selection: { start: 32.2, len: 2, duration: 64.2, muted: true } });
  assert.equal(nativeTrim({ ...clip, start: 622 }, 20).action, "confirm");
});
test("cancel stops capture and switching editors keeps the selection", () => {
  assert.equal(nativeTrim({ ...clip, cancelled: true }, 100).action, "cancel");
  assert.equal(nativeTrim(null, 100).action, "cancel");
  const switched = nativeTrim({ ...clip, standard: true }, 100);
  assert.equal(switched.action, "standard");
  assert.equal(switched.selection?.start, 32.2);
});
test("invalid native times never skip the editor", () => {
  for (const fields of [{ start: -1 }, { start: 623 }, { length: 4 }, { length: 21 }, { duration: NaN }, { length: 10.2 }])
    assert.equal(nativeTrim({ ...clip, ...fields }, 20).action, "standard");
});

const exported = {
  clipOnly: true, start: 0, length: 20, duration: 20, muted: true, clipBytes: 123456,
  clipUri: "content://app.glimpse.mobile.fileprovider/my_cache_images/moment-exports/b938f58a-c4d1-4770-a7e5-ff704b83eb71.mp4"
};
test("local exports use only the short MP4 and its own timeline", () => {
  const choice = nativeTrim(exported, 100);
  assert.equal(choice.action, "confirm");
  assert.deepEqual(choice.file, { uri: exported.clipUri, size: 123456, type: "video/mp4", name: "Glimpse-clip.mp4", duration: 2 });
  assert.deepEqual(choice.selection, { start: 0, len: 2, duration: 2, muted: true, clipOnly: true });
});
test("incomplete exports never fall back to sending the original", () => {
  for (const change of [{ clipBytes: 0 }, { clipUri: undefined }, { clipUri: "content://media/video/8" },
    { start: 322 }, { duration: 321 }, { standard: true }, { clipOnly: false }, { length: -1 }])
    assert.equal(nativeTrim({ ...exported, ...change }, 100).action, "cancel");
});
