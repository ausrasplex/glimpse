import { test } from "node:test";
import assert from "node:assert/strict";
import { nativeSequence } from "../src/client/nativeSequence";

const cut = { m: { id: "v1", kind: "video", ownerId: "u", src: "/playback", status: "READY" }, start: 1.2, end: 2.6, muted: true };
test("native sequence preserves project trim order and does not request another user's original", () => {
  const other = { ...cut, m: { ...cut.m, ownerId: "other", id: "v2" }, muted: false };
  assert.deepEqual(nativeSequence([other, cut], "u"), [
    { id: "v2", from: 1200, to: 2600, original: false, muted: false },
    { id: "v1", from: 1200, to: 2600, original: true, muted: true }
  ]);
});
test("native preview never silently drops invalid clips or photos", () => {
  for (const invalid of [{ ...cut, end: NaN }, { ...cut, start: 3 }, { ...cut, m: { ...cut.m, kind: "photo" } },
    { ...cut, m: { ...cut.m, id: "../other" } }, { ...cut, m: { ...cut.m, status: "PROCESSING" } }])
    assert.equal(nativeSequence([cut, invalid], "u"), null);
  assert.equal(nativeSequence([], "u"), null);
  assert.equal(nativeSequence(Array(366).fill(cut), "u"), null);
});

test("shared original requests are scoped to the granted entry, even for repeated media", () => {
  const shared = { ...cut, entryId: "entry_one", shareOriginal: true };
  const list = nativeSequence([shared, { ...shared, entryId: "two", shareOriginal: false },
    { ...shared, entryId: "../invalid" }, cut], "viewer");
  assert.deepEqual(list?.map(c => [c.original, c.sharedEntry]), [
    [true, "entry_one"], [false, undefined], [false, undefined], [false, undefined]
  ]);
  assert.equal(nativeSequence([shared], "u")?.[0].sharedEntry, undefined);
});
