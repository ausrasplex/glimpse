type Row = {
  entry: string; id: string; owner: string; shared: boolean; enabled: boolean;
  bytes: number; key: string | null; start: number; end: number; muted: boolean;
  date: string; created: Date;
};

export function phonePlan(rows: Row[], ids: string[], user: string) {
  const selected = new Set(ids);
  if (!ids.length || ids.length > 365 || selected.size !== ids.length || rows.length !== ids.length) return null;
  const cuts = [];
  for (const r of [...rows].sort((a,b) => a.date.localeCompare(b.date) || +a.created - +b.created)) {
    const own = r.owner === user;
    const from = Math.round(r.start * 1000), to = Math.round(r.end * 1000);
    if (!selected.delete(r.entry) || (!own && !(r.enabled && r.shared)) || !r.key ||
        !Number.isSafeInteger(r.bytes) || r.bytes <= 0 || !Number.isSafeInteger(from) ||
        !Number.isSafeInteger(to) || from < 0 || to <= from) return null;
    cuts.push({ id: r.id, entry: r.entry, own, bytes: r.bytes, from, to, muted: r.muted });
  }
  return cuts;
}
