import { currentPoster } from "../server/posters";
import { pruneLogs } from "../server/processingLog";
import { segments } from "./cache";
import { mediaSlots, segmentSlots } from "./performance";
import { maintain } from "./maintenance";
// The Glimpse worker: consumes BullMQ jobs and runs scheduled tasks.
import { Worker, type Job } from "bullmq";
import { redis, Q } from "../server/queue";
import { ensureStorage } from "../server/storage";
import { getSettings } from "../server/settings";
import { db, schema } from "../server/db";
import { and, eq, isNull, or } from "drizzle-orm";
import { processMedia, importImmich, motionVideo, makePoster, recolour } from "./media";
import { processTrack, backfillPeaks } from "./music";
import { renderMash } from "./mash";
import { runReminders, runBackup, cleanup, deleteObjects } from "./system";
import { ffmpegVersion, gpuInfo } from "./ff";
import { enqueue } from "../server/queue";

const log = (...a: unknown[]) => console.log("[worker]", ...a);

async function main() {
  const conn = redis();
  await ensureStorage().catch((e) => log("storage check failed:", (e as Error).message));
  const ff = await ffmpegVersion();
  const gpu = await gpuInfo();
  log("starting ·", ff, "·", gpu.note);

  const media = new Worker(Q.media, async (job: Job, token) => {
    if (job.name === "maintenance") return maintain(job, token);
    if (job.name === "immich") return importImmich(job.data.mediaId, job.data.userId, job.data.assetId);
    if (job.name === "poster") return makePoster(job.data.mediaId);
    if (job.name === "recolour") return recolour(job.data.mediaId);
    if (job.name === "motion") return motionVideo(job.data.mediaId, job.data.fromId);
    return processMedia(job.data.mediaId, undefined, job.timestamp);
  }, { connection: conn, concurrency: mediaSlots, lockDuration: 10 * 60e3 });

  log("media slots", mediaSlots, "segments per mash", segmentSlots);
  media.on("active", job => {
    if (process.env.GLIMPSE_TIMINGS === "true" && job.name !== "maintenance")
      log("media queue wait (ms)", job.name, Date.now() - job.timestamp);
  });
  const s0 = await getSettings();
  const mash = new Worker(Q.mash, async (job: Job) => renderMash(job.data.mashId, job.timestamp), { connection: conn, concurrency: Math.max(1, Math.min(4, s0.concurrency)), lockDuration: 30 * 60e3 });
  const track = new Worker(Q.track, async (job: Job) => processTrack(job.data.trackId), { connection: conn, concurrency: 1, lockDuration: 10 * 60e3 });
  const system = new Worker(Q.system, async (job: Job) => {
    if (job.name === "backup") return runBackup(true);
    if (job.name === "delete") return deleteObjects(job.data.keys || [], job.data.prefixes || []);
  }, { connection: conn, concurrency: 1 });
  for (const w of [media, mash, track, system]) w.on("failed", (j, e) => log("job failed", j?.name, j?.id, e.message));

  // Anything left mid-way by a restart goes back on the queue.
  const stale = await db.select().from(schema.mashes).where(or(eq(schema.mashes.status, "rendering"), eq(schema.mashes.status, "queued")));
  for (const m of stale) await enqueue.renderMash(m.id);
  const staleMedia = await db.select().from(schema.media).where(eq(schema.media.status, "PROCESSING"));
  for (const m of staleMedia) await enqueue.processMedia(m.id);
  // Clips from before HDR handling and trim-start posters: put right in the background, once each.
  const older = await db.select({ id: schema.media.id }).from(schema.media)
    .where(and(eq(schema.media.kind, "video"), eq(schema.media.status, "READY"), isNull(schema.media.posterAt)));
  for (const m of older) await enqueue.recolour(m.id).catch(() => undefined);
  if (older.length) log("checking", older.length, "older clips for HDR colour and posters");
  // One low-priority job per video with missing or outdated project thumbnails.
  const { media: videos, entries, entryPosters } = schema;
  const pending = await db.selectDistinct({ id: videos.id }).from(entries)
    .innerJoin(videos, eq(videos.id, entries.mediaId)).leftJoin(entryPosters, currentPoster)
    .where(and(eq(videos.kind, "video"), eq(videos.status, "READY"), isNull(entryPosters.entryId)));
  // Queue in small batches without delaying the worker heartbeat on large libraries.
  void (async () => {
    for (let i = 0; i < pending.length; i += 20) {
      await Promise.all(pending.slice(i, i + 20).map(video =>
        enqueue.makePoster(video.id, 20).catch(e => log("poster backfill", e))));
    }
  })();
  backfillPeaks().catch((e) => log("waveforms:", (e as Error).message));

  const beat = () => conn.set("glimpse:worker", JSON.stringify({ at: Date.now(), ffmpeg: ff, gpu: !!gpu.device, gpuNote: gpu.note }), "EX", 60).catch(() => undefined);
  await beat();
  setInterval(beat, 15e3);
  // Every minute: reminders, scheduled backups, and keep render concurrency in step with Settings.
  setInterval(async () => {
    try { await runReminders(); } catch (e) { log("reminders:", (e as Error).message); }
    try { await runBackup(false); } catch (e) { log("backup:", (e as Error).message); }
    try { const s = await getSettings(); const c = Math.max(1, Math.min(4, s.concurrency)); if (mash.concurrency !== c) mash.concurrency = c; } catch { /* ignore */ }
  }, 60e3);
  const sweepLogs = () => pruneLogs().catch(() => log("log cleanup failed"));
  void sweepLogs();
  setInterval(sweepLogs, 3600e3);
  if (segments.limit) setInterval(() => void segments.expire(), 5 * 60e3);
  setInterval(() => cleanup().catch((e) => log("cleanup:", (e as Error).message)), 3600e3);
  setTimeout(() => cleanup().catch(() => undefined), 30e3);

  const stop = async () => { log("stopping"); await Promise.allSettled([media.close(), mash.close(), track.close(), system.close()]); process.exit(0); };
  process.on("SIGTERM", stop); process.on("SIGINT", stop);
}

main().catch((e) => { console.error("[worker] fatal", e); process.exit(1); });
