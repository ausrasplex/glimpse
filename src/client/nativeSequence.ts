// A raw cut uses the selected project trims, before music sync or styling.
type Source = { id?: string; kind?: string; ownerId?: string; status?: string; src?: string };
type Cut = { entryId?: string; shareOriginal?: boolean; m: Source; start: number; end: number; muted: boolean };

export function nativeSequence(cuts: Cut[], userId: string) {
  if (!cuts.length || cuts.length > 365) return null;
  const list = [];
  for (const { m, start, end, muted, entryId, shareOriginal } of cuts) {
    if (m.kind !== "video" || m.status !== "READY" || !m.src || !m.id || !/^[\w-]+$/.test(m.id)) return null;
    const from = Math.round(start * 1000), to = Math.round(end * 1000);
    if (!Number.isSafeInteger(from) || !Number.isSafeInteger(to) || from < 0 || to <= from) return null;
    const own = m.ownerId === userId;
    const shared = !own && shareOriginal === true && entryId && /^[\w-]+$/.test(entryId);
    list.push({ id: m.id, from, to, original: own || !!shared, muted: !!muted,
      ...(shared ? { sharedEntry: entryId } : {}) });
  }
  return list;
}
