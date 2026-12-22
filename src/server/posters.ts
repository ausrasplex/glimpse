import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "./db";
import { sha256 } from "./ids";

const { entries: e, media: m, entryPosters: p } = schema;

// A project or trim change must never expose an unrelated frame. During a
// rebuild keep the previous matching image available until its replacement is ready.
const matchingTrim = and(eq(p.entryId, e.id), eq(p.mediaId, e.mediaId),
  eq(p.projectId, e.projectId),
  sql`${p.startAt} = coalesce(${e.trimStart}, ${m.clipStart})`);

export const currentPoster = and(matchingTrim, eq(p.source, m.posterKey));

export const posterBytes = sql<number>`coalesce((select sum(ep.bytes) from entry_posters ep where ep.media_id = ${m.id}), 0)`;

export async function projectThumbs(projects: string[]) {
  const result = new Map<string, string | null>();
  if (!projects.length) return result;
  const rows = await db.select({ id: e.id, key: p.fileKey }).from(e)
    .innerJoin(m, eq(m.id, e.mediaId)).leftJoin(p, matchingTrim)
    .where(and(inArray(e.projectId, projects), eq(m.kind, "video")));
  for (const row of rows) result.set(row.id, row.key
    ? `/api/files/entry/${encodeURIComponent(row.id)}/poster?v=${sha256(row.key).slice(0, 16)}` : null);
  return result;
}

// Access to a different project with the same media is insufficient.
export async function entryPosterFile(entryId: string, userId: string | null, invite: string | null) {
  if (!userId && !invite) return null;
  const [row] = await db.select({ key: p.fileKey, project: e.projectId, kind: m.kind, photo: m.posterKey })
    .from(e).innerJoin(m, eq(m.id, e.mediaId)).leftJoin(p, matchingTrim).where(eq(e.id, entryId));
  if (!row) return null;
  const key = row.kind === "photo" ? row.photo : row.key;
  if (userId) {
    const t = schema.members;
    const member = await db.query.members.findFirst({ where: and(eq(t.projectId, row.project),
      eq(t.userId, userId), eq(t.status, "ACTIVE")) });
    if (member) return key;
  }
  if (invite) {
    const inv = await db.query.invites.findFirst({ where: eq(schema.invites.tokenHash, sha256(invite)) });
    if (inv?.projectId === row.project && inv.status === "pending" && inv.expiresAt > new Date()) return key;
  }
  return null;
}
