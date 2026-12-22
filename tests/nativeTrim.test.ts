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
