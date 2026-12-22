import { currentPoster } from "../server/posters";
import { activity, diagnosis, type Outcome } from "../server/processingLog";
// Uploaded clips and photos: probe, playback copy, poster, frame strip. Also Immich imports.
import { mkdir, rm, stat, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable } from "node:stream";
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { and, eq, isNull, sql } from "drizzle-orm";
import { db, schema } from "../server/db";
import { id } from "../server/ids";
import type { Mode } from "../server/maintenance";
import { probeOriginal } from "./cache";
import { timer, together } from "./performance";
import { deleteKeys, mediaInput, putFile, keys, putStream } from "../server/storage";
import { getSettings } from "../server/settings";
import { decrypt } from "../server/crypto";
import { env } from "../server/env";
import { ffmpeg, ffmpegProgress, probe, orientOf, run, gpuFor, noteEncoder, sdrStill, isHdr, SDR_TAGS, type Probe } from "./ff";
import { h264, playbackInput, withGpu } from "./encode";
import { takenDayFrom } from "../shared/dates";
import { embeddedVideoAt } from "../shared/media";

export const STRIP_FRAMES = 20;
export const tmpDir = async (name: string) => { const d = join(env.dataDir, "tmp", name); await mkdir(d, { recursive: true }); return d; };
const size = async (f: string) => (await stat(f)).size;

// When and on which day a photo was taken, from its EXIF. Read from the original: converted copies drop it.
async function photoTaken(file: string, tz: string) {
  try {
    const exifr = (await import("exifr")).default;
    const x = await exifr.parse(file, { pick: ["DateTimeOriginal", "OffsetTimeOriginal", "CreateDate", "OffsetTime"], reviveValues: false }) as Record<string, string> | undefined;
    if (!x) return null;
    const when = x.DateTimeOriginal || x.CreateDate;
    return when ? takenDayFrom(when + (x.OffsetTimeOriginal || x.OffsetTime || ""), tz) : null;
  } catch { return null; }
}
const ownerTz = async (userId: string) => (await db.query.users.findFirst({ where: eq(schema.users.id, userId) }))?.tz || "UTC";

async function setMedia(id: string, o: Partial<typeof schema.media.$inferInsert>) {
  await db.update(schema.media).set(o).where(eq(schema.media.id, id));
}

// Convert HEIC/HEIF to JPEG with libheif's tool when ffmpeg can't read it.
async function readableImage(src: string, dir: string): Promise<string> {
  try { const p = await probe(src); if (p.width > 0) return src; } catch { /* fall through */ }
  const out = join(dir, "converted.jpg");
  // libheif renamed heif-convert to heif-dec; try both.
  try { await run("heif-dec", ["-q", "92", src, out], { timeoutMs: 120e3 }); }
  catch { await run("heif-convert", ["-q", "92", src, out], { timeoutMs: 120e3 }); }
  return out;
}

// A motion photo's video part: where it starts and how long it runs, if there is one ffmpeg can read.
async function embeddedMotion(file: string, dir: string): Promise<{ at: number; duration: number } | null> {
  try {
    const buf = await readFile(file);
    const at = embeddedVideoAt(buf);
    if (at == null) return null;
    const out = join(dir, "motion.mp4");
    await writeFile(out, buf.subarray(at));
    const p = await probe(out);
    return p.vcodec && p.duration >= 0.3 ? { at, duration: Math.round(p.duration * 10) / 10 } : null;
  } catch { return null; }
}

// Make a new video glimpse from a motion photo's video part: cut out of the original, or copied from Immich.
export async function motionVideo(mediaId: string, fromId: string) {
  const f = await db.query.media.findFirst({ where: eq(schema.media.id, fromId) });
  const src = f?.motionVideo || "";
  if (!f || !f.originalKey || !src) { await setMedia(mediaId, { status: "FAILED", error: "That photo has no video part." }); return; }
  if (src.startsWith("immich:")) return importImmich(mediaId, f.ownerId, src.slice(7));
  const dir = await tmpDir("motion-" + mediaId);
  try {
    const ext = (f.originalKey.match(/\.[a-z0-9]+$/i) || [".jpg"])[0];
    const orig = await mediaInput(f.originalKey, join(dir, "photo" + ext));
    const buf = await readFile(orig);
    const out = join(dir, "original.mp4");
    await writeFile(out, buf.subarray(Number(src.slice(9))));
    const key = keys.mediaOriginal(f.ownerId, mediaId, ".mp4");
    await putFile(key, out, "video/mp4");
    await setMedia(mediaId, { originalKey: key, size: await size(out), mime: "video/mp4", status: "PROCESSING", progress: 15 });
  } catch (e) {
    await setMedia(mediaId, { status: "FAILED", error: "Couldn't get the video from this photo. " + (e as Error).message.slice(0, 300) });
    return;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  await processMedia(mediaId);
}

// ---------- Poster frame ----------
// A JPEG from a video, with HDR turned into ordinary colour. If this ffmpeg can't tone-map, a plain still beats none.
async function still(args: (filter: string) => string[], color: Probe["color"]) {
  const tm = sdrStill(color);
  if (tm) { try { await ffmpeg(args(tm)); return; } catch (e) { console.error("[media] tone-mapping failed, plain still instead:", (e as Error).message.slice(0, 200)); } }
  await ffmpeg(args(""));
}
const posterOf = (src: string, at: number, out: string, color: Probe["color"]) =>
  still((tm) => ["-ss", at.toFixed(2), "-i", src, "-frames:v", "1", "-vf", tm + "scale='if(gt(iw,ih),-2,480)':'if(gt(iw,ih),480,-2)'", "-q:v", "4", out], color);

// The media poster remains available to old clients. It never uses a project's private override.
const frameTime = (start: number, duration: number) =>
  Math.round(Math.min(Math.max(0, start), Math.max(0, duration - 0.1)) * 100) / 100;

async function posterTime(mediaId: string, duration: number) {
  const m = await db.query.media.findFirst({ where: eq(schema.media.id, mediaId) });
  const used = await db.query.entries.findFirst({ where: eq(schema.entries.mediaId, mediaId), columns: { id: true } });
  return frameTime(used && m ? m.clipStart : duration * 0.2, duration);
}

type Video = typeof schema.media.$inferSelect;
type Entry = typeof schema.entries.$inferSelect;

// Publish only if the source and trim still match. Different jobs use different
// object names and scratch directories, so a late write cannot overwrite a newer frame.
async function saveEntryPoster(m: Video, e: Entry, file: string) {
  const key = keys.mediaPrefix(m.ownerId, m.id) + id() + "-entry.jpg";
  const bytes = await size(file);
  const startAt = e.trimStart ?? m.clipStart;
  const { entries, media, entryPosters: p } = schema;
  await putFile(key, file, "image/jpeg");
  let discard: string | undefined = key;
  try {
    discard = await db.transaction(async tx => {
      const [source] = await tx.select().from(media).where(eq(media.id, m.id)).for("update");
      if (!source || source.posterKey !== m.posterKey || source.playbackKey !== m.playbackKey) return key;
      const [cur] = await tx.select().from(entries).where(eq(entries.id, e.id)).for("update");
      if (!cur || cur.mediaId !== m.id || cur.projectId !== e.projectId ||
        (cur.trimStart ?? source.clipStart) !== startAt) return key;
      const [old] = await tx.select().from(p).where(eq(p.entryId, e.id));
      const values = { mediaId: m.id, projectId: e.projectId, startAt, fileKey: key, source: m.posterKey!, bytes };
      await tx.insert(p).values({ entryId: e.id, ...values }).onConflictDoUpdate({ target: p.entryId, set: values });
      return old?.fileKey;
    });
  } finally {
    if (discard) await deleteKeys([discard]).catch(err => console.error("[poster] cleanup", err));
  }
}

export async function makePoster(mediaId: string, prepared?: { playback: string; poster: string; source: string }) {
  const { media, entries, entryPosters: p } = schema;
  const m = await db.query.media.findFirst({ where: eq(media.id, mediaId) });
  if (!m || m.kind !== "video" || m.status !== "READY" || !m.playbackKey || !m.posterKey) return;
  const at = await posterTime(mediaId, m.duration);
  const legacy = m.posterAt == null || Math.abs(m.posterAt - at) >= 0.005;
  const missing = await db.select({ entry: entries }).from(entries)
    .innerJoin(media, eq(media.id, entries.mediaId)).leftJoin(p, currentPoster)
    .where(and(eq(entries.mediaId, mediaId), isNull(p.entryId)));
  if (!legacy && !missing.length) return;
  const dir = await tmpDir("poster-" + id());
  try {
    const ready = prepared?.source === m.posterKey ? prepared : null;
    let playback = ready?.playback;
    let color: Probe["color"] | undefined;
    const frames = new Map<number, string>();
    // Reuse the frame already extracted by the upload or rebuild. Backfill
    // matching frames from the small JPEG without downloading a video from S3.
    const frame = async (time: number) => {
      const previous = frames.get(time);
      if (previous) return previous;
      const file = join(dir, frames.size + ".jpg");
      if (time === at && !legacy) {
        if (ready) return ready.poster;
        try {
          const existing = await mediaInput(m.posterKey!, file);
          frames.set(time, existing);
          return existing;
        } catch { /* Regenerate if the old poster is missing. */ }
      }
      playback ??= await mediaInput(m.playbackKey!, join(dir, "playback.mp4"));
      color ??= (await probe(playback)).color;
      await posterOf(playback, time, file, color);
      frames.set(time, file);
      return file;
    };
    if (legacy) {
      await putFile(m.posterKey, await frame(at), "image/jpeg");
      await db.update(media).set({ posterAt: at }).where(and(eq(media.id, mediaId), eq(media.posterKey, m.posterKey)));
    }
    for (const { entry } of missing) {
      const file = await frame(frameTime(entry.trimStart ?? m.clipStart, m.duration));
      await saveEntryPoster(m, entry, file);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * A clip made before HDR was handled (no poster time recorded): if it's HDR, make its playback copy, poster and strip
 * again in ordinary colour; otherwise just redo its poster at the trim's start. Runs once per clip.
 */
export async function recolour(mediaId: string) {
  const m = await db.query.media.findFirst({ where: eq(schema.media.id, mediaId) });
  if (!m || m.kind !== "video" || m.status !== "READY" || m.posterAt != null || !m.originalKey) return;
  const dir = await tmpDir("recolour-" + mediaId);
  let hdr = false;
  try {
    const ext = m.originalKey.match(/\.[a-z0-9]+$/i)?.[0] || ".mp4";
    const orig = await mediaInput(m.originalKey, join(dir, "original" + ext));
    hdr = isHdr((await probeOriginal(orig)).color);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  if (hdr) return processMedia(mediaId);
  return makePoster(mediaId);
}

// Publish a complete set of new files together. Readers keep the old set until the row changes.
async function publishVideo(m: typeof schema.media.$inferSelect, playback: string, poster: string, strip: string, at: number, thumbnails: boolean) {
  const base = keys.mediaPrefix(m.ownerId, m.id) + id() + "-";
  const posterKey = base + "poster.jpg", stripKey = base + "strip.jpg";
  const playbackKey = thumbnails ? m.playbackKey : base + "playback.mp4";
  const derivedSize = (await size(playback)) + (await size(poster)) + (await size(strip));
  const staged = [posterKey, stripKey, thumbnails ? null : playbackKey];
  const clean = (files: (string | null)[]) => deleteKeys(files).catch(e => console.error("[maintenance] cleanup", e));
  try {
    if (!thumbnails && playbackKey) await putFile(playbackKey, playback, "video/mp4");
    await putFile(posterKey, poster, "image/jpeg");
    await putFile(stripKey, strip, "image/jpeg");
  } catch (e) {
    await clean(staged);
    throw e;
  }
  const t = schema.media;
  const changed = await db.update(t).set({ playbackKey, posterKey, stripKey, posterAt: at, derivedSize })
    .where(and(eq(t.id, m.id), eq(t.status, "READY"),
      sql`${t.playbackKey} is not distinct from ${m.playbackKey}`,
      sql`${t.posterKey} is not distinct from ${m.posterKey}`))
    .returning({ id: t.id });
  if (!changed.length) {
    await clean(staged);
    return "skipped";
  }
  await clean([m.posterKey, m.stripKey, thumbnails ? null : m.playbackKey]);
  await makePoster(m.id, { playback, poster, source: posterKey });
  return "updated";
}

export async function processMedia(mediaId: string, mode?: Mode, queued?: number) {
  const m = await db.query.media.findFirst({ where: eq(schema.media.id, mediaId) });
  if (!m) return "skipped";
  const rebuild = !!mode && mode !== "retry";
  const thumbnails = mode === "thumbnails";
  if (rebuild && (m.kind !== "video" || m.status !== "READY")) return "skipped";
  if (mode === "retry" && m.status !== "FAILED") return "skipped";
  const source = thumbnails ? m.playbackKey : m.originalKey;
  if (!source) return "skipped";
  const s = await getSettings();
  const event = activity(mediaId, mode || m.kind);
  if (queued) event.details.queueMs = Math.max(0, Date.now() - queued);
  if (m.size != null) event.details.bytes = m.size;
  let outcome: Outcome = "success";
  const clock = timer(mode || m.kind);
  const dir = await tmpDir((mode ? "maintenance-" + id() : "media-" + mediaId));
  try {
    await event.begin();
    if (!mode) await setMedia(mediaId, { status: "PROCESSING", progress: 5, error: null });
    const ext = (source.match(/\.[a-z0-9]+$/i) || [".bin"])[0];
    const orig = await mediaInput(source, join(dir, "original" + ext));
    clock.mark("inputMs");
    if (!mode) await setMedia(mediaId, { progress: 20 });

    if (m.kind === "photo") {
      const img = await readableImage(orig, dir);
      const p = await probe(img);
      clock.mark("probeMs");
      Object.assign(event.details, { width: p.width, height: p.height, codec: ext.slice(1) });
      const poster = join(dir, "poster.jpg");
      // Display copy: up to 1920 on the long side, rotation applied.
      await ffmpeg(["-i", img, "-frames:v", "1", "-vf", "scale='if(gt(iw,ih),min(1920,iw),-2)':'if(gt(iw,ih),-2,min(1920,ih))'", "-q:v", "3", poster]);
      const pp = await probe(poster);
      const taken = m.takenDay ? null : await photoTaken(orig, await ownerTz(m.ownerId));
      const motion = await embeddedMotion(orig, dir);
      const posterKey = keys.mediaPoster(m.ownerId, m.id);
      await putFile(posterKey, poster, "image/jpeg");
      await setMedia(mediaId, {
        status: "READY", error: null, progress: 100, posterKey, derivedSize: await size(poster), width: pp.width || p.width, height: pp.height || p.height,
        orient: orientOf(pp.width || p.width, pp.height || p.height), duration: 10, codec: ext.replace(".", "").toUpperCase(), converted: /heic|heif/i.test(ext),
        ...(taken ? { takenDay: taken.day, takenAt: m.takenAt ?? taken.at } : {}),
        ...(motion ? { motionVideo: "embedded:" + motion.at, motionDuration: motion.duration } : {})
      });
      return;
    }

    const p = thumbnails ? await probe(orig) : await probeOriginal(orig);
    clock.mark("probeMs");
    if (!p.vcodec || p.duration <= 0) throw new Error("This file doesn't contain a video Glimpse can read.");
    Object.assign(event.details, { width: p.width, height: p.height, codec: p.vcodec || "unknown",
      primaries: p.color.primaries || "unknown", space: p.color.space || "unknown",
      transfer: p.color.transfer || "unknown", duration: p.duration });
    if (p.pixelFormat) event.details.pixelFormat = p.pixelFormat;
    if (p.frameRate) event.details.frameRate = p.frameRate;
    if (p.audioCodec) event.details.audioCodec = p.audioCodec;
    event.details.rotation = p.rotation;
    if (mode === "hdr" && !isHdr(p.color)) { outcome = "skipped"; return "skipped"; }
    const short = s.playback === "1080" ? 1080 : 720;
    const playback = thumbnails ? orig : join(dir, "playback.mp4");
    let pc = p.color;
    if (!thumbnails) {
      // Playback copy: H.264/AAC that every browser plays. ffmpeg applies the rotation tag itself.
      // HDR becomes ordinary colour here, after scaling down (cheaper), so the copy, its poster and filmstrip look right
      // everywhere, GPU encoding included (it drops HDR tags, which left the colours washed out).
      const encode = async (tm: string) => withGpu(await gpuFor("playback", s.gpu), (device) => {
        const enc = h264(device, 24, 30);
        event.details.encoder = device ? "VAAPI" : "CPU";
        noteEncoder(mediaId, device);
        return playbackInput(device, p.vcodec, before => ffmpegProgress([
          ...before, "-i", orig, "-map", "0:v:0", "-map", "0:a:0?",
          "-vf", `scale='if(gt(iw,ih),-2,min(${short},iw))':'if(gt(iw,ih),min(${short},ih),-2)',${tm}format=yuv420p${enc.filter}`,
          ...enc.video, ...(tm ? SDR_TAGS : []),
          "-c:a", "aac", "-b:a", "128k", "-ac", "2", "-movflags", "+faststart", playback
        ], p.duration, (done) => { if (!mode) setMedia(mediaId, { progress: Math.round(5 + done * 65) }).catch(() => undefined); }, 60 * 60e3));
      });
      const tm = sdrStill(p.color);
      if (tm) {
        try { await encode(tm); pc = { transfer: "bt709", primaries: "bt709", space: "bt709" }; }
        catch (e) { if (mode) throw e; console.error("[media] tone-mapping failed, keeping HDR colour:", (e as Error).message.slice(0, 200)); await encode(""); }
      } else await encode("");
    }
    if (!thumbnails) clock.mark("encodeMs");
    if (!mode) await setMedia(mediaId, { progress: 70 });
    // Stills from the playback copy (still HDR only if tone-mapping wasn't possible above; then the stills try again).
    const poster = join(dir, "poster.jpg");
    const at = await posterTime(mediaId, p.duration);
    // Both reads are independent. Wait for both before deleting scratch files on errors.
    // Frame strip for the trimmer: 20 frames side by side, evenly spread.
    const strip = join(dir, "strip.jpg");
    const fps = Math.max(0.05, STRIP_FRAMES / Math.max(0.5, p.duration));
    await together([
      posterOf(playback, at, poster, pc),
      still((tm) => ["-i", playback, "-vf", `fps=${fps.toFixed(4)},${tm}scale=-2:120,crop='min(iw,96)':120,tile=${STRIP_FRAMES}x1`, "-frames:v", "1", "-q:v", "5", strip], pc)
    ]);
    clock.mark("previewsMs");
    if (rebuild) {
      const result = await publishVideo(m, playback, poster, strip, at, thumbnails);
      if (result === "skipped") outcome = "skipped";
      return result;
    }
    const pk = keys.mediaPlayback(m.ownerId, m.id), ok = keys.mediaPoster(m.ownerId, m.id), sk = keys.mediaStrip(m.ownerId, m.id);
    await putFile(pk, playback, "video/mp4");
    await putFile(ok, poster, "image/jpeg");
    await putFile(sk, strip, "image/jpeg");
    const taken = m.takenDay ? null : takenDayFrom(p.creation, await ownerTz(m.ownerId));
    await setMedia(mediaId, {
      status: "READY", error: null, progress: 100, playbackKey: pk, posterKey: ok, posterAt: at, stripKey: sk,
      derivedSize: (await size(playback)) + (await size(poster)) + (await size(strip)),
      width: p.width, height: p.height, orient: orientOf(p.width, p.height), duration: Math.round(p.duration * 10) / 10,
      codec: p.vcodec?.toUpperCase() ?? null, converted: p.vcodec !== "h264",
      ...(taken ? { takenDay: taken.day, takenAt: m.takenAt ?? taken.at } : {})
    });
    // Saved (and trimmed) while this was running: catch the poster up to the chosen start.
    await makePoster(mediaId, { playback, poster, source: ok }).catch((e) => console.error("[media] poster", mediaId, (e as Error).message));
  } catch (e) {
    outcome = "failed";
    event.details.error = diagnosis(e);
    if (mode) throw e;
    console.error("[media]", mediaId, (e as Error).message);
    await setMedia(mediaId, { status: "FAILED", error: "Couldn't process this file. " + (e as Error).message.slice(0, 300) });
  } finally {
    await event.finish(outcome, clock.snapshot());
    clock.finish({ storage: env.storage, bytes: m.size });
    await rm(dir, { recursive: true, force: true });
  }
}

// ---------- Immich ----------
export async function immichFetch(userId: string, path: string, init?: RequestInit) {
  const s = await getSettings();
  if (!s.immich.on || !s.immich.url) throw new Error("Immich import is turned off.");
  const u = await db.query.users.findFirst({ where: eq(schema.users.id, userId) });
  const key = decrypt(u?.immichKeyEnc);
  if (!key) throw new Error("Connect your Immich account in Profile first.");
  const r = await fetch(s.immich.url.replace(/\/$/, "") + path, { ...init, headers: { ...(init?.headers || {}), "x-api-key": key, Accept: "application/json" } });
  if (!r.ok) throw new Error(`Immich answered ${r.status}${r.status === 401 ? " (check the API key)" : ""}`);
  return r;
}

export async function importImmich(mediaId: string, userId: string, assetId: string) {
  const m = await db.query.media.findFirst({ where: eq(schema.media.id, mediaId) });
  if (!m) return;
  try {
    await setMedia(mediaId, { status: "UPLOADING", progress: 5 });
    const info = (await (await immichFetch(userId, `/api/assets/${encodeURIComponent(assetId)}`)).json()) as { type?: string; originalFileName?: string; originalMimeType?: string; fileCreatedAt?: string; localDateTime?: string; livePhotoVideoId?: string | null };
    const name = info.originalFileName || "immich";
    const ext = (name.match(/\.[a-z0-9]+$/i) || [info.type === "IMAGE" ? ".jpg" : ".mp4"])[0].toLowerCase();
    const key = keys.mediaOriginal(userId, mediaId, ext);
    const r = await immichFetch(userId, `/api/assets/${encodeURIComponent(assetId)}/original`, { headers: { Accept: "*/*" } });
    if (!r.body) throw new Error("Immich sent an empty file.");
    const dir = await tmpDir("immich-" + mediaId);
    const tmp = join(dir, "original" + ext);
    await pipeline(Readable.fromWeb(r.body as unknown as import("node:stream/web").ReadableStream), createWriteStream(tmp));
    const bytes = await size(tmp);
    await putFile(key, tmp, info.originalMimeType || "application/octet-stream");
    await rm(dir, { recursive: true, force: true });
    // Immich's localDateTime is the wall-clock time where it was taken (labelled UTC), so its date is the filmed day.
    const taken = info.fileCreatedAt ? new Date(info.fileCreatedAt) : null;
    const local = info.localDateTime ? takenDayFrom(info.localDateTime.replace(/Z$/i, ""), "UTC") : null;
    await setMedia(mediaId, { originalKey: key, size: bytes, fileName: name, mime: info.originalMimeType || null, kind: info.type === "IMAGE" ? "photo" : "video", takenAt: taken && !isNaN(taken.getTime()) ? taken : null, takenDay: local ? local.day : null, status: "PROCESSING", progress: 15 });
    // Live Photos (and motion photos Immich has split): Immich keeps the video as its own asset.
    if (info.type === "IMAGE" && info.livePhotoVideoId) {
      try {
        const v = (await (await immichFetch(userId, "/api/assets/" + encodeURIComponent(info.livePhotoVideoId))).json()) as { duration?: string };
        const [h, mi, se] = String(v.duration || "0:0:0").split(":").map(Number);
        const dur = (h || 0) * 3600 + (mi || 0) * 60 + (se || 0);
        if (dur >= 0.3) await setMedia(mediaId, { motionVideo: "immich:" + info.livePhotoVideoId, motionDuration: Math.round(dur * 10) / 10 });
      } catch { /* no video part then */ }
    }
    await processMedia(mediaId);
  } catch (e) {
    console.error("[immich]", mediaId, (e as Error).message);
    await setMedia(mediaId, { status: "FAILED", error: "Couldn't copy from Immich. " + (e as Error).message.slice(0, 300) });
  }
}

export { putStream };
