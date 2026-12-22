import { test } from "node:test";
import assert from "node:assert/strict";
import { adminStartMaintenance, adminCancelMaintenance, adminReprocessClip } from "../src/server/maintenance";
import type { Ctx } from "../src/server/actions/types";
import { mediaOut } from "../src/server/bootstrap";
import { sdrStill } from "../src/worker/ff";

test("only admins may start or cancel server-wide maintenance", async () => {
  const ctx = { user: { role: "USER" } } as Ctx;
  await assert.rejects(adminStartMaintenance(ctx, { mode: "videos" }), { status: 403 });
  await assert.rejects(adminCancelMaintenance(ctx, { run: "abc" }), { status: 403 });
  await assert.rejects(adminStartMaintenance({ user: { role: "ADMIN" } } as Ctx, { mode: "unknown" }), { status: 400 });
});

test("rebuilding thumbnails changes cached URLs even at the same trim, without invalidating playback", () => {
  const m = { id: "a", kind: "video", status: "READY", posterAt: 0.5, playbackKey: "a/playback.mp4",
    posterKey: "a/poster.jpg", stripKey: "a/strip.jpg" } as Parameters<typeof mediaOut>[0];
  const before = mediaOut(m, false);
  const after = mediaOut({ ...m, posterKey: "a/new-poster.jpg", stripKey: "a/new-strip.jpg" }, false);
  assert.equal(after.src, before.src);
  assert.notEqual(after.thumb, before.thumb);
  assert.notEqual(after.strip, before.strip);
  assert.match(after.thumb!, /[?]t=0.50&v=new$/);
  assert.notEqual(mediaOut({ ...m, playbackKey: "a/new-playback.mp4" }, false).src, before.src);
});

test("HLG rolls off highlights without desaturation while PQ and SDR stay unchanged", () => {
  const filter = (transfer: string | null) => sdrStill({ transfer, primaries: "bt2020", space: "bt2020nc" });
  assert.match(filter("arib-std-b67"), /mobius:param=0\.3:desat=0,/);
  assert.match(filter("smpte2084"), /mobius:param=0\.8:desat=0,/);
  assert.equal(filter("bt709"), "");
  assert.equal(filter(null), "");
});

test("single-video jobs reject non-admins and never fall back to a library-wide job", async () => {
  const admin = { user: { role: "ADMIN" } } as Ctx;
  const member = { user: { role: "USER" } } as Ctx;
  for (const mode of ["hdr", "videos", "thumbnails"]) {
    await assert.rejects(adminReprocessClip(member, { mediaId: "m", mode }), { status: 403 });
    for (const mediaId of [undefined, null, 42, "", "  "])
      await assert.rejects(adminReprocessClip(admin, { mediaId, mode }), { status: 400 });
  }
  for (const mode of ["retry", "unknown", ["hdr"], null])
    await assert.rejects(adminReprocessClip(admin, { mediaId: "m", mode }), { status: 400 });
});
