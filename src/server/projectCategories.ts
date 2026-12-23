type Category = { id: string; userId: string; name: string; color: string; daily: boolean };
type Membership = { projectId: string; role: string; status: string; userId: string | null; categoryId: string | null };

// Resolve categories for active projects at read time. Keep personal IDs for identical
// categories so older clients can still filter by their own Diary and Freestyle IDs.
export function projectCategories<T extends Category>(userId: string, members: Membership[], rows: T[]) {
  const categories = rows.filter(c => c.userId === userId);
  const byId = new Map(rows.map(c => [c.id, c]));
  const active = new Set(members.filter(m => m.userId === userId && m.status === "ACTIVE").map(m => m.projectId));
  const ids = new Map<string, string>();
  for (const m of members) {
    if (m.status !== "ACTIVE" || m.role !== "OWNER" || !active.has(m.projectId)) continue;
    const c = m.categoryId && byId.get(m.categoryId);
    if (!c || c.userId !== m.userId) continue;
    const match = c.userId === userId ? c : categories.find(x =>
      x.name === c.name && x.daily === c.daily && x.color === c.color);
    if (!match) categories.push(c);
    ids.set(m.projectId, (match || c).id);
  }
  return { categories, ids };
}
