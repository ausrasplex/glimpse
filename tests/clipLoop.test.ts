import { test } from "node:test";
import assert from "node:assert/strict";
import { clipLoop } from "../src/client/clipLoop";

function video(src = "") {
  const events = new EventTarget();
  return Object.assign(events, {
    src, currentTime: 0, paused: true, style: {}, readyState: 4, seeking: false,
    pause() { this.paused = true; },
    async play() { this.paused = false; events.dispatchEvent(new Event("playing")); },
    removeAttribute() { this.src = ""; },
    load() {}
  }) as unknown as HTMLVideoElement;
}

function setup(t: import("node:test").TestContext) {
  const first = video("clip.mp4"), second = video();
  Object.assign(globalThis, { requestAnimationFrame: () => 1, cancelAnimationFrame: () => {} });
  const player = clipLoop(first, second, 5, 6);
  t.after(() => {
    player.dispose();
    Reflect.deleteProperty(globalThis, "requestAnimationFrame");
    Reflect.deleteProperty(globalThis, "cancelAnimationFrame");
  });
  player.setPlaying(true);
  return { first, second, player };
}

test("viewer alternates prepared clips and ignores late end events from the hidden video", t => {
  const { first, second } = setup(t);
  assert.equal(second.src, first.src);
  assert.equal(second.currentTime, 5);
  first.currentTime = 6;
  first.dispatchEvent(new Event("timeupdate"));
  second.currentTime = 5.3;
  first.dispatchEvent(new Event("ended"));
  assert.equal(first.style.opacity, "0");
  assert.equal(first.currentTime, 5);
  assert.equal(second.currentTime, 5.3);
  assert.equal(second.paused, false);
  Object.assign(second, { ended: true, paused: true });
  second.dispatchEvent(new Event("ended"));
  assert.equal(first.paused, false);
  assert.equal(second.paused, true);
});

test("pause and resume preserve position, disposal stops both players", t => {
  const { first, second, player } = setup(t);
  first.currentTime = 5.4;
  player.setPlaying(false);
  assert.equal(first.currentTime, 5.4);
  player.setPlaying(true);
  assert.equal(first.currentTime, 5.4);
  player.dispose();
  first.dispatchEvent(new Event("ended"));
  assert.ok(first.paused && second.paused);
  assert.equal(second.src, "");
});

test("a slow standby seek falls back to the current video", t => {
  const { first, second } = setup(t);
  Object.assign(second, { seeking: true });
  first.currentTime = 6;
  first.dispatchEvent(new Event("timeupdate"));
  assert.equal(first.currentTime, 5);
  assert.equal(first.paused, false);
  assert.equal(second.paused, true);
});
