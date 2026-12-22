// One server-wide batch. BullMQ keeps the snapshot and checkpoint across worker restarts.
import { canSeeMedia } from "./files";
import { and, eq, isNotNull } from "drizzle-orm";
import { db, schema } from "./db";
import { id } from "./ids";
import { Q, queue, redis } from "./queue";
import type { Action } from "./actions/types";
import { fail } from "./core";

// Keep IDs out of the job payload. Each checkpoint and admin refresh reads constant-size data.
const snapshot = (run: string) => "glimpse:maintenance:ids:" + run;
const pageSize = 500;
const ttl = 7 * 86400;
export async function itemAt(run: string, index: number) {
  const key = snapshot(run);
  const page = await redis().hget(key, String(Math.floor(index / pageSize)));
  if (!page) throw new Error("Maintenance snapshot expired. Start the task again.");
  if (index % pageSize === 0) await redis().expire(key, ttl);
  return (JSON.parse(page) as string[])[index % pageSize];
}

const batch = "media-maintenance";
const starting = "glimpse:maintenance:start";
export const stopKey = (run: string) => "glimpse:maintenance:stop:" + run;
export type Mode = "hdr" | "videos" | "thumbnails" | "retry";
export type Batch = { run: string; mode: Mode; total: number; single?: boolean };
export type Counts = { updated: number; skipped: number; failed: number };
export function counts(progress: unknown): Counts {
  return progress && typeof progress === "object" ? progress as Counts : { updated: 0, skipped: 0, failed: 0 };
}

export async function startMaintenance(mode: unknown, target?: { mediaId: string }) {
  if (mode !== "hdr" && mode !== "videos" && mode !== "thumbnails" && mode !== "retry") return fail(400, "Unknown maintenance task.");
  const run = id();
  const client = redis();
  const q = queue(Q.media);
  // Serialize replacement of the previous finished job, including simultaneous clicks by two admins.
  if (!await client.set(starting, run, "EX", 60, "NX")) return fail(409, "Maintenance is already starting.");
  try {
    const previous = await q.getJob(batch);
    if (previous && !previous.finishedOn) return fail(409, "A maintenance task is already running.");
    const m = schema.media;
    const ready = and(eq(m.status, "READY"), eq(m.kind, "video"));
    const match = target
      ? and(ready, eq(m.id, target.mediaId), isNotNull(mode === "thumbnails" ? m.playbackKey : m.originalKey))
      : mode === "retry" ? eq(m.status, "FAILED") : ready;
    const rows = await db.select({ id: m.id }).from(m).where(match);
    if (target && rows.length !== 1) return fail(409, "Video or source unavailable. Refresh and try again.");
    if (await client.get(starting) !== run) return fail(409, "Start timed out. Please try again.");
    if (rows.length) {
      const pages: Record<string, string> = {};
      for (let i = 0; i < rows.length; i += pageSize) {
        pages[i / pageSize] = JSON.stringify(rows.slice(i, i + pageSize).map(r => r.id));
      }
      await client.hset(snapshot(run), pages);
      await client.expire(snapshot(run), ttl);
    }
    if (previous) {
      await previous.remove();
      await client.del(snapshot(previous.data.run), stopKey(previous.data.run));
    }
    const data: Batch = { run, mode, total: rows.length, single: !!target };
    await q.add("maintenance", data, { jobId: batch, priority: 20 });
    return run;
  } finally {
    await client.eval("if redis.call('get',KEYS[1]) == ARGV[1] then return redis.call('del',KEYS[1]) end", 1, starting, run);
  }
}

export async function maintenanceStatus() {
  const job = await queue(Q.media).getJob(batch);
  if (!job) return null;
  const { run, mode, total } = job.data as Batch;
  const active = !job.finishedOn;
  const stopping = active && !!await redis().exists(stopKey(run));
  // Only aggregate numbers leave the server, even for an admin on a shared instance.
  return { run, mode, total, single: !!job.data.single, ...counts(job.progress), active, stopping,
    state: active ? (stopping ? "Stopping" : "In progress") : job.failedReason ? "Interrupted" : job.returnvalue === "cancelled" ? "Cancelled" : "Finished" };
}

export async function cancelMaintenance(run: unknown) {
  const task = await maintenanceStatus();
  if (!task?.active || task.run !== run) return fail(409, "That task is no longer active.");
  await redis().set(stopKey(task.run), "1", "EX", ttl);
}

export const adminStartMaintenance: Action = async ({ user }, args) => {
  if (user.role !== "ADMIN") return fail(403, "Only admins can do that.");
  await startMaintenance(args.mode);
};

export const adminCancelMaintenance: Action = async ({ user }, args) => {
  if (user.role !== "ADMIN") return fail(403, "Only admins can do that.");
  await cancelMaintenance(args.run);
};

// A separate action prevents a missing ID (or an older server) from starting a library-wide job.
export const adminReprocessClip: Action = async ({ user }, { mediaId, mode }) => {
  if (user.role !== "ADMIN") return fail(403, "Only admins can reprocess clips.");
  if (typeof mediaId !== "string" || !mediaId.trim() || typeof mode !== "string" || !["videos", "hdr", "thumbnails"].includes(mode))
    return fail(400, "Choose a video and a reprocessing option.");
  if (!await canSeeMedia(user.id, mediaId, null)) return fail(404, "Video unavailable.");
  return { run: await startMaintenance(mode, { mediaId }) };
};
