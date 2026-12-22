import { test } from "node:test";
import assert from "node:assert/strict";
import { watchPreview } from "../src/client/preview";

test("preview fails once on decode error, including errors before mount", () => {
  const video = new EventTarget() as HTMLVideoElement;
  let failures = 0;
  const stop = watchPreview(video, () => failures++);
  video.dispatchEvent(new Event("error"));
  video.dispatchEvent(new Event("error"));
  stop();
  assert.equal(failures, 1);
  Object.assign(video, { error: { code: 4 } });
  watchPreview(video, () => failures++)();
  assert.equal(failures, 2);
});

test("a stalled preview times out but hidden and disposed previews do not", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const video = new EventTarget() as HTMLVideoElement;
  let failures = 0;
  const stop = watchPreview(video, () => failures++);
  t.mock.timers.tick(6000);
  Object.assign(page, { hidden: true });
  page.dispatchEvent(new Event("visibilitychange"));
  t.mock.timers.tick(300000);
  assert.equal(failures, 0);
  page.hidden = false;
  page.dispatchEvent(new Event("visibilitychange"));
  t.mock.timers.tick(6501);
  assert.equal(failures, 1);
  stop();
  watchPreview(video, () => failures++)();
  t.mock.timers.tick(7000);
  assert.equal(failures, 1);
});

test("presented video frames keep a healthy preview active", t => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let frame = () => {};
  const video = Object.assign(new EventTarget(), {
    requestVideoFrameCallback(cb: () => void) { frame = cb; return 1; },
    cancelVideoFrameCallback() {}
  }) as unknown as HTMLVideoElement;
  const stop = watchPreview(video, () => assert.fail("unexpected fallback"));
  for (let i = 0; i < 20; i++) { t.mock.timers.tick(1000); frame(); }
  stop();
});

const page = Object.assign(new EventTarget(), { hidden: false });
Object.defineProperty(globalThis, "document", { value: page });
