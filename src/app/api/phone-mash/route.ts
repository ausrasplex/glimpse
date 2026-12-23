import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/server/db";
import { handle, requireUser, checkOrigin, json } from "@/server/http";
import { fail } from "@/server/core";
import { phonePlan } from "@/server/phonePlan";
import { streamObject } from "@/server/files";
import { id } from "@/server/ids";
import { checkQuota, streamBodyTo, VIDEO_MAX } from "@/server/uploads";
import { keys, deleteKeys } from "@/server/storage";
import { getSettings } from "@/server/settings";
import { cleanSettings } from "@/server/actions/mash";

export const dynamic = "force-dynamic";

// Resolve trims and permissions from the database, including on each original request.
async function resolve(req: Request) {
  checkOrigin(req);
  const { user } = await requireUser();
  const q = new URL(req.url).searchParams;
  const project = q.get("project") || "";
  const ids = (q.get("entries") || "").split(",");
  if (ids.length > 365 || ids.some(x => !/^[\w-]{1,60}$/.test(x))) fail(400, "Choose 1–365 videos.");
  const { entries: e, media: m, projects: p, members: a } = schema;
  const rows = await db.select({
    entry: e.id, id: m.id, owner: m.ownerId, shared: e.shareOriginal, enabled: p.phoneMash,
    bytes: m.size, key: m.originalKey, date: e.date, created: e.createdAt, muted: e.muted,
    start: sql<number>`coalesce(${e.trimStart},${m.clipStart})`, end: sql<number>`coalesce(${e.trimEnd},${m.clipEnd})`,
    name: p.name
  }).from(e).innerJoin(p, eq(p.id,e.projectId)).innerJoin(m,eq(m.id,e.mediaId))
    .innerJoin(a,and(eq(a.projectId,p.id),eq(a.userId,user.id),eq(a.status,"ACTIVE")))
    .where(and(eq(p.id,project),inArray(e.id,ids),eq(m.status,"READY"),eq(m.kind,"video")));
  const cuts = phonePlan(rows,ids,user.id);
  if (!cuts) return fail(403,"Some originals aren't available. Check project and clip sharing, or use the server.");
  return { cuts, rows, user, project };
}

export const POST = handle(async (req: Request) => json({ cuts: (await resolve(req)).cuts }));

export const GET = handle(async (req: Request) => {
  const { rows } = await resolve(req);
  if (rows.length !== 1 || rows[0].id !== new URL(req.url).searchParams.get("media")) return fail(404,"Clip changed.");
  const response = await streamObject(req, rows[0].key!, "application/octet-stream");
  response.headers.set("Cache-Control","private, no-store");
  response.headers.set("Content-Type","application/octet-stream");
  response.headers.set("X-Content-Type-Options","nosniff");
  return response;
});

// Back up the completed MP4 as a private mash without queuing another encode.
export const PUT = handle(async (req: Request) => {
  const { cuts, rows, user, project } = await resolve(req);
  const bytes = Number(req.headers.get("content-length"));
  if (!Number.isSafeInteger(bytes) || bytes < 512 || bytes > VIDEO_MAX) return fail(413,"Invalid video size.");
  await checkQuota(user.id,bytes);
  const mid = id("ms_"), key = keys.mash(mid);
  const title = (rows[0].name + " · Phone mash").slice(0,60);
  const settings = cleanSettings({ audio:"clips", stamp:{on:false}, label:{on:false}, fill:"bars" },(await getSettings()).mashQuality || "high");
  try {
    const size = await streamBodyTo(req,key,"video/mp4",bytes, head => {
      if (head.toString("ascii",4,8) !== "ftyp") fail(415,"Expected an MP4.");
    });
    if (size !== bytes) fail(400,"Incomplete upload.");
    await db.insert(schema.mashes).values({
      id:mid, projectId:project, projectName:rows[0].name, ownerId:user.id, title, defaultTitle:title,
      entryIds:cuts.map(c=>c.entry), range:"custom", custom:{from:rows.map(r=>r.date).sort()[0],to:rows.map(r=>r.date).sort().at(-1)},
      settings, status:"ready", progress:100, shared:false, outputKey:key, size,
      duration:cuts.reduce((s,c)=>s+c.to-c.from,0)/1000, finishedAt:new Date()
    });
  } catch (error) { await deleteKeys([key]); throw error; }
  return json({ mashId:mid });
});
