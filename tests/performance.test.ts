import { test, after } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, writeFile, readFile, rm, readdir } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { bounded, together } from "../src/worker/performance";
import { playbackInput } from "../src/worker/encode";
import { probeOriginal, segmentKey, SegmentCache } from "../src/worker/cache";
import { mediaInput } from "../src/server/storage";

const dir = await mkdtemp(join(tmpdir(), "glimpse-perf-"));
after(() => rm(dir, { recursive: true, force: true }));
process.env.STORAGE = "local";
process.env.MEDIA_DIR = dir;

test("local sources stay in place and replacing a source invalidates its probe", async () => {
  const file = join(dir, "clip.mp4");
  await writeFile(file, "first");
  assert.equal(await mediaInput("clip.mp4", join(dir, "copy")), file);
  assert.deepEqual(await readdir(dir), ["clip.mp4"]);
  await assert.rejects(mediaInput("../clip.mp4", "unused"));
  await assert.rejects(mediaInput("missing", "unused"));
  let calls = 0;
  const inspect = async () => ({ duration: ++calls, width: 1, height: 1, rotation: 0,
    vcodec: null, hasAudio: false, creation: null, isImage: false,
    color: { transfer: null, primaries: null, space: null } });
  assert.equal((await probeOriginal(file, inspect)).duration, 1);
  assert.equal((await probeOriginal(file, inspect)).duration, 1);
  await writeFile(file, "second");
  assert.equal((await probeOriginal(file, inspect)).duration, 2);
});

test("segment keys ignore output paths but respect trims, overlays and source changes", async () => {
  const file = join(dir, "source"), overlay = join(dir, "text");
  await writeFile(file, "clip");
  await writeFile(overlay, "A");
  const key = (out: string, start = "0") => segmentKey(file, overlay, out, ["-ss", start, "-i", file, "-i", overlay, out]);
  const original = await key("one");
  assert.equal(await key("two"), original);
  assert.notEqual(await key("two", "1"), original);
  await writeFile(overlay, "B");
  assert.notEqual(await key("two"), original);
  await writeFile(overlay, "A");
  await writeFile(file, "new clip");
  assert.notEqual(await key("two"), original);
});

test("cache isolates scratch writes and evicts the least recently used segment", async () => {
  const cache = new SegmentCache(4, dir);
  const file = join(dir, "scratch");
  await writeFile(file, "ab");
  await Promise.all([cache.save("a", file), cache.save("b", file)]);
  await writeFile(file, "cd");
  assert.ok(await cache.restore("a", file));
  assert.equal(await readFile(file, "utf8"), "ab");
  await cache.save("c", file);
  assert.equal(await cache.restore("b", file), false);
  assert.ok(await cache.restore("a", file));
});

test("worker settings are bounded and failed batches drain before cleanup", async () => {
  assert.equal(bounded("99", 2, 1, 4), 4);
  assert.equal(bounded("0", 2, 1, 4), 1);
  assert.equal(bounded("1.5", 2, 1, 4), 2);
  let done = false;
  await assert.rejects(together([Promise.reject(new Error("encoder")), new Promise<void>(resolve => {
    setImmediate(() => { done = true; resolve(); });
  })]), /encoder/);
  assert.ok(done);
});

test("optional HEVC decode retries software decode while retaining the GPU encoder", async () => {
  process.env.GLIMPSE_VAAPI_DECODE = "true";
  const calls: string[][] = [];
  await playbackInput("gpu", "hevc", async args => {
    calls.push(args);
    if (args.includes("-hwaccel")) throw new Error("unsupported");
  });
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], ["-vaapi_device", "gpu"]);
  assert.deepEqual(await playbackInput(null, "hevc", async args => args), []);
  assert.deepEqual(await playbackInput("gpu", "h264", async args => args), ["-vaapi_device", "gpu"]);
});
