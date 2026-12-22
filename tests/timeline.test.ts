import { test } from "node:test";
import assert from "node:assert/strict";
import { timeline, visibleTiles } from "../src/client/timeline";

test("the filmstrip extends off screen and centres the first and last selections", () => {
  const t = timeline(360, 64.2, 2);
  assert.ok(360 + t.limit > 3000);
  assert.equal(t.windowWidth + 2 * t.pad, 360);
  assert.equal(t.time(-30), 0);
  assert.equal(t.time(t.limit + 30), 62.2);
  assert.equal(t.position(t.last), t.limit);
  assert.equal(t.time(t.position(32.2) + 78), 33.7);
});

test("tenths survive rotation and quick length changes", () => {
  for (const width of [320, 360, 480]) {
    for (const len of [0.5, 1, 1.5, 2, 2.5, 10]) {
      const t = timeline(width, 64.2, len);
      for (let i = 0; i <= t.last * 10; i++) assert.equal(t.time(t.position(i / 10)), i / 10);
      assert.equal(t.bound(99), +(64.2 - len).toFixed(1));
    }
  }
});

test("full-length selections cannot move, and short clips have finite geometry", () => {
  for (const duration of [0.3, 0.5, 1, 2.5]) {
    const t = timeline(360, duration, Math.max(0.5, duration));
    assert.equal(t.limit, 0);
    assert.equal(t.time(10), 0);
    assert.equal(t.position(0), 0);
    assert.ok(isFinite(t.scale));
  }
});

test("only visible and nearby frames are mounted, even for an hour of footage", () => {
  const t = timeline(360, 3600, 1);
  for (const start of [0, 145.5, 3599]) {
    const tiles = visibleTiles(360, t.scale, start, 3600);
    assert.ok(tiles.length > 0 && tiles.length < 60);
    assert.ok(tiles.every(x => x.center > 0 && x.center < 3600 && x.width > 0));
    assert.ok(tiles[0].at <= start);
    const end = tiles[tiles.length - 1];
    assert.ok(end.at + end.width / t.scale >= start + 1);
  }
});
