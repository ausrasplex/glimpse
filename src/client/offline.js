// Offline mode is a local capture workspace. Keep a small allowlist instead of
// caching authenticated media links, previous entries, profiles or admin data.
export function captureSnapshot(db) {
  const id = db?.session?.userId;
  if (!id || db.offline || !db.users.some(user => user.id === id)) return null;
  const active = new Set(db.members.filter(m => m.userId === id && m.status === "ACTIVE" && !m.archived)
    .map(m => m.projectId));
  const projects = db.projects.filter(p => active.has(p.id)).map(({ id, name }) => ({ id, name }));
  const moods = (db.moods?.[id] || []).filter(m => !m.hidden).map(({ id, label, color }) => ({ id, label, color }));
  const limit = db.server.clipLimit;
  return { version: 1, owner: id, projects, moods, limit: limit ? { on: !!limit.on, max: limit.max } : null };
}

export function restoreCapture(data) {
  if (data?.version !== 1 || typeof data.owner !== "string" || !data.owner ||
      !Array.isArray(data.projects) || !Array.isArray(data.moods) ||
      !data.projects.every(p => typeof p?.id === "string" && typeof p.name === "string") ||
      !data.moods.every(m => typeof m?.label === "string" && typeof m.color === "string")) return null;
  const id = data.owner;
  return {
    offline: true, session: { userId: id }, users: [{ id }], server: { setupDone: true, clipLimit: data.limit },
    projects: data.projects, moods: { [id]: data.moods },
    members: data.projects.map(p => ({ projectId: p.id, userId: id, status: "ACTIVE" })),
    entries: [], categories: [], media: [], mashes: [], tracks: [], reminders: [], notifications: []
  };
}

export function unavailable(error) {
  return !!error?.offline || error?.name === "TimeoutError" || error?.name === "AbortError" ||
    (error instanceof TypeError && !error.status) || error?.status >= 500;
}
