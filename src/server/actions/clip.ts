import { and, desc, eq, gte, inArray, sql } from "drizzle-orm";
import { schema } from "../db";
import { fail } from "../core";
import { canSeeMedia } from "../files";
import type { Action } from "./types";

export const clipInfo: Action = async ({ db, user, settings }, { mediaId }) => {
  if (typeof mediaId !== "string" || !mediaId || !await canSeeMedia(user.id, mediaId, null))
    return fail(404, "Video unavailable.");
  const m = await db.query.media.findFirst({ where: eq(schema.media.id, mediaId) });
  if (!m || m.kind !== "video") return fail(404, "Video unavailable.");

  const l = schema.processingLogs;
  const recent = and(eq(l.item, mediaId), gte(l.startedAt, new Date(Date.now() - settings.logDays * 86400000)));
  // Thumbnail jobs probe the playback copy. Never report its SDR tags as the original's.
  const source = inArray(l.activity, ["video", "hdr", "videos", "retry"]);
  const [probe, last] = await Promise.all([
    db.query.processingLogs.findFirst({ where: and(recent, source, sql`${l.details} ? 'transfer'`), orderBy: desc(l.startedAt) }),
    db.query.processingLogs.findFirst({ where: and(recent, inArray(l.activity, ["video", "hdr", "videos", "retry", "thumbnails"])), orderBy: desc(l.startedAt) })
  ]);
  const admin = user.role === "ADMIN";
  const d = probe?.details;
  return {
    fileName: user.id === m.ownerId || (admin && settings.privacy === "private") ? m.fileName : null,
    mime: m.mime, codec: m.codec || d?.codec, size: m.size, derivedSize: m.derivedSize,
    frameRate: d?.frameRate, audioCodec: d?.audioCodec, rotation: d?.rotation,
    transfer: d?.transfer, pixelFormat: d?.pixelFormat, primaries: d?.primaries, space: d?.space,
    original: !!m.originalKey, playback: !!m.playbackKey,
    last: last && { activity: last.activity, status: last.status, startedAt: last.startedAt.getTime(),
      elapsed: last.details.totalMs, encoder: last.details.encoder, error: admin ? last.details.error : undefined }
  };
};
