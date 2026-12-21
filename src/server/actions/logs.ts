import { and, eq, isNotNull, sql } from "drizzle-orm";
import { schema } from "../db";
import { fail } from "../core";
import { saveSettings } from "../settings";
import { pruneLogs } from "../processingLog";
import { enqueue, Q, queue } from "../queue";
import type { Action } from "./types";

const logs = schema.processingLogs;
const date = (v: unknown, fallback: number) => typeof v === "number" && Number.isFinite(v) && v > 0 && v < 4e12 ? v : fallback;

// Apply visibility before filtering. Hidden filenames and owners cannot be guessed from counts.
export const adminLogs: Action = async ({ db, user, settings }, a) => {
  if (user.role !== "ADMIN") return fail(403, "Admins only.");
  const names = settings.privacy === "private";
  const cutoff = Date.now() - settings.logDays * 86400000;
  const cutoffDate = new Date(cutoff).toISOString();
  const from = new Date(Math.max(cutoff, date(a.from, cutoff))).toISOString();
  const to = new Date(date(a.to, Date.now() + 60000)).toISOString();
  const today = new Date(date(a.today, Date.now())).toISOString();
  const filters = [sql`l.started_at >= ${from} and l.started_at < ${to}`];
  if (a.kind) filters.push(sql`l.activity = ${String(a.kind)}`);
  if (a.status) filters.push(sql`l.status = ${String(a.status)}`);
  if (names && a.owner) filters.push(sql`u.id = ${String(a.owner)}`);
  if (names && a.search) filters.push(sql`strpos(lower(coalesce(m.file_name, r.title, '')), lower(${String(a.search).slice(0, 200)})) > 0`);
  const source = sql`from processing_logs l
    left join media m on l.activity <> 'mash' and m.id = l.item
    left join mashes r on l.activity = 'mash' and r.id = l.item
    left join users u on u.id = coalesce(m.owner_id, r.owner_id)
    where ${sql.join(filters, sql` and `)}`;
  const limit = a.export === true ? 2000 : 30;
  const page = Number.isSafeInteger(a.page) ? Math.max(0, Math.min(100000, Number(a.page))) : 0;
  const rows = await db.execute(sql`select l.id, l.started_at as "startedAt", l.finished_at as "finishedAt",
    l.activity, l.status,
    case when l.activity in ('video','photo') and l.finished_at is not null then
      l.details || coalesce((select jsonb_build_object('uploadMs', up.details->'sessionMs',
        'elapsedMs', round(extract(epoch from (l.finished_at - up.started_at)) * 1000))
        from processing_logs up where up.id = 'upload-' || l.item and up.status = 'success'
          and up.started_at <= l.started_at and up.started_at >= ${cutoffDate}
          and abs(extract(epoch from (l.started_at - up.finished_at)) * 1000 - coalesce((l.details->>'queueMs')::numeric,0)) < 60000),
        '{}'::jsonb)
      else l.details end as details,
    ${names ? sql`coalesce(m.file_name,r.title)` : sql`null`} as name,
    ${names ? sql`u.name` : sql`null`} as owner,
    coalesce(l.status = 'failed' and (r.status = 'failed' or
      (l.activity <> 'upload' and m.status = 'FAILED' and m.original_key is not null)), false) as retry
    ${source} order by l.started_at desc, l.id desc limit ${limit} offset ${page * 30}`);
  const summary = await db.execute(sql`select count(*)::int as total,
    count(*) filter(where l.status = 'success')::int as success,
    count(*) filter(where l.status = 'failed')::int as failed,
    count(*) filter(where l.status = 'success' and l.activity <> 'upload' and l.finished_at >= ${today})::int as today,
    round(avg((l.details->>'totalMs')::numeric) filter(where l.status = 'success' and l.activity <> 'upload')) as ms,
    round(0.008 * sum((l.details->>'bytes')::numeric) filter(where l.activity = 'upload' and l.status = 'success')
      / nullif(sum((l.details->>'sessionMs')::numeric) filter(where l.activity = 'upload' and l.status = 'success'),0),1) as mbps,
    count(*) filter(where l.details->>'encoder' = 'CPU' and l.status = 'success')::int as cpu,
    count(*) filter(where l.details->>'encoder' = 'VAAPI' and l.status = 'success')::int as gpu,
    sum((l.details->>'savedMs')::bigint) filter(where l.status = 'success') as saved,
    sum((l.details->>'cacheHits')::int) filter(where l.status = 'success') as hits,
    sum((l.details->>'segments')::int) filter(where l.status = 'success') as segments
    ${source}`);
  return { rows: rows.rows, summary: summary.rows[0], names, days: settings.logDays };
};

export const adminLogRetention: Action = async ({ user }, a) => {
  if (user.role !== "ADMIN") return fail(403, "Admins only.");
  if (a.days !== 7 && a.days !== 30 && a.days !== 90) return fail(400, "Choose 7, 30 or 90 days.");
  await saveSettings({ logDays: a.days });
  await pruneLogs(a.days);
};

export const adminRetryLog: Action = async ({ db, user }, a) => {
  if (user.role !== "ADMIN") return fail(403, "Admins only.");
  const [row] = await db.select().from(logs).where(and(eq(logs.id, String(a.id)), eq(logs.status, "failed")));
  if (!row || row.activity === "upload") return fail(409, "This item cannot be retried.");
  const { mashes, media } = schema;
  // Claim only failed items. If queueing fails, allow the admin to try again.
  if (row.activity === "mash") {
    const [m] = await db.update(mashes).set({ status: "queued", progress: 0 })
      .where(and(eq(mashes.id, row.item), eq(mashes.status, "failed"))).returning({ id: mashes.id });
    if (!m) return fail(409, "This render is no longer failed.");
    try { await enqueue.renderMash(m.id); }
    catch (err) {
      await db.update(mashes).set({ status: "failed" }).where(and(eq(mashes.id, m.id), eq(mashes.status, "queued")));
      throw err;
    }
  } else {
    const [m] = await db.update(media).set({ status: "PROCESSING", progress: 0 })
      .where(and(eq(media.id, row.item), eq(media.status, "FAILED"), isNotNull(media.originalKey))).returning({ id: media.id });
    if (!m) return fail(409, "This item is no longer failed or has no original.");
    try {
      // The original job ID can still be retained in BullMQ's completed set.
      await queue(Q.media).add("process", { mediaId: m.id }, { removeOnComplete: 200, removeOnFail: 500 });
    } catch (err) {
      await db.update(media).set({ status: "FAILED" }).where(and(eq(media.id, m.id), eq(media.status, "PROCESSING")));
      throw err;
    }
  }
};
