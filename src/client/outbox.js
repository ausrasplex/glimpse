// One record per confirmed Android capture. Never persist auth headers, tokens or thumbnails.
// Uploads already started during editing can be adopted without opening another session.
const prefix = (server, owner) => "glimpse.outbox.1:" + JSON.stringify([server, owner]) + ":";
export function records(storage, server, owner) {
  const scope = prefix(server, owner);
  const rows = [];
  for (let i = 0; i < storage.length; i++) {
    const key = storage.key(i);
    if (!key?.startsWith(scope)) continue;
    try {
      const item = JSON.parse(storage.getItem(key));
      if (item && key === scope + item.id) rows.push(item);
    } catch { /* Leave unreadable records alone. */ }
  }
  return rows.sort((a, b) => a.created - b.created);
}

export function receipt(entries, owner, item) {
  const matching = entries.filter(e => e.authorId === owner && e.mediaId === item.mediaId);
  if (!matching.length) return false;
  if (item.args.projectIds.every(id => matching.some(e => e.projectId === id))) return true;
  throw Object.assign(new Error("Only some projects are visible. Check your project access."), { status: 409 });
}

// Checkpoint each transition before its next network request. A lost save response
// must be reconciled against the server before resending the action.
export async function deliver(item, io) {
  if (!item.mediaId) {
    try {
      item.mediaId = await io.upload(item, session => {
        item.session = session;
        io.write(item);
      });
    } catch (error) {
      if (error.status === 404 && item.session) {
        const { media } = await io.bootstrap();
        const old = media.find(m => m.id === item.session.mediaId);
        if (old && ["PROCESSING", "READY"].includes(old.status)) item.mediaId = old.id;
        else {
          item.session = null;
          io.write(item);
          throw new Error("Upload expired. Restarting automatically.");
        }
      } else throw error;
    }
    if (!item.mediaId) throw new Error("Waiting for upload confirmation.");
    io.write(item);
  }
  if (item.pin) {
    await io.release(item.pin);
    item.pin = null;
    io.write(item);
  }
  if (item.submitted && receipt((await io.bootstrap()).entries, io.owner, item)) return;
  item.submitted = true;
  io.write(item);
  await io.save({ ...item.args, mediaId: item.mediaId, queued: true });
}

const active = new Map();
const liveJobs = new Map();
const changed = () => window.dispatchEvent(new Event("glimpse-queue"));
const keyFor = (server, owner, id) => prefix(server, owner) + id;

export function storageChoice() {
  return JSON.parse(localStorage.getItem("glimpse.uploadFolder") || "null");
}

function prune(app) {
  // Gather names from every account. A sign-out must never erase an unsynced file.
  const keep = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key?.startsWith("glimpse.outbox.1:")) {
        const row = JSON.parse(localStorage.getItem(key));
        if (row.pin) keep.push(row.pin);
      }
    }
    app.media.pruneQueue(keep).catch(() => {});
  } catch { /* Skip cleanup if we cannot establish the complete set. */ }
}

export async function queueCapture(app, owner, draft, job, args) {
  const server = app.server;
  const key = keyFor(server, owner, draft.liveId);
  if (localStorage.getItem(key)) return;
  let file = job.file;
  let pinned = null;
  if (!job.mediaId && !draft.mediaId) {
    try {
      pinned = await app.media.pinClip(file.uri, file.size, storageChoice()?.tree || "");
      file = { ...file, uri: pinned.uri };
    } catch (error) {
      if (!job.mediaId) throw error;
    }
  }
  const item = { id: draft.liveId, created: Date.now(), file, args, pin: pinned?.name,
    session: job.session || null, mediaId: job.mediaId || draft.mediaId || null };
  try {
    if (app.server !== server) throw new Error("Server changed.");
    localStorage.setItem(key, JSON.stringify(item));
  } catch {
    if (item.pin) app.media.releaseClip(item.pin).catch(() => {});
    throw new Error("Couldn’t save on this device. Free some storage and try again.");
  }
  job.queued = true;
  job.onSession = session => {
    const current = JSON.parse(localStorage.getItem(key));
    if (current) localStorage.setItem(key, JSON.stringify({ ...current, session }));
  };
  if (!item.mediaId && !job.error && !job.deferred) liveJobs.set(key, job);
  changed();
}

export function watchQueue(app, owner, api, refresh, show) {
  const server = app.server;
  const token = app.token;
  const valid = () => !stopped && server === app.server && token === app.token;
  let stopped = false;
  const check = () => { if (!valid()) throw new Error("Session changed."); };
  const request = async (path, options) => {
    check();
    const value = await api(path, { ...options, signal: AbortSignal.timeout(45000) });
    check();
    return value;
  };
  const write = item => localStorage.setItem(keyFor(server, owner, item.id), JSON.stringify(item));
  function remove(item) {
    const key = keyFor(server, owner, item.id);
    localStorage.removeItem(key);
    liveJobs.delete(key);
    if (item.pin) app.media.releaseClip(item.pin).catch(() => {});
  }
  async function send(item, key) {
    const job = liveJobs.get(key);
    const io = {
      owner, write,
      release: async name => { await app.media.releaseClip(name).catch(() => {}); },
      bootstrap: async () => {
        const data = await request("/api/bootstrap");
        if (data?.session?.userId !== owner) throw new Error("Sign in to the original account.");
        return data;
      },
      upload: async (row, started) => {
        check();
        if (job) {
          try { return await job.promise; }
          finally { row.session = job.session || row.session; liveJobs.delete(key); }
        }
        return app.upload(row.file, row.file.type, { onStart: started }, row.session).promise;
      },
      save: async args => {
        const result = await request("/api/act", { method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ type: "saveCapture", args }) });
        if (!result?.ok) throw new Error("Waiting for save confirmation.");
      }
    };
    try {
      await deliver(item, io);
      remove(item);
      if (valid()) refresh();
    } catch (error) {
      item.attempt = (item.attempt || 0) + 1;
      item.error = error.message || "Waiting for a connection.";
      item.blocked = [400, 403, 409, 413, 415].includes(error.status) || (error.status === 404 && !!item.mediaId);
      item.next = Date.now() + Math.min(300000, 5000 * 2 ** Math.min(6, item.attempt - 1));
      write(item);
    } finally {
      active.delete(key);
      changed();
    }
  }
  function pump() {
    if (!valid()) return;
    const items = records(localStorage, server, owner);
    const rows = items.map(item => {
      const key = keyFor(server, owner, item.id);
      if (!active.has(key) && active.size < 2 && !item.blocked && !(item.next > Date.now()) && navigator.onLine !== false) {
        active.set(key, true);
        void send(item, key);
      }
      return { ...item, busy: active.has(key) };
    });
    show(rows);
  }
  function retry(id, discard = false) {
    if (!valid() || active.has(keyFor(server, owner, id))) return;
    const item = records(localStorage, server, owner).find(row => row.id === id);
    if (!item) return;
    if (discard) {
      liveJobs.get(keyFor(server, owner, id))?.cancel?.();
      remove(item);
    }
    else write({ ...item, next: 0, blocked: false, error: null });
    pump();
  }
  function reconnect() {
    if (!valid()) return;
    for (const item of records(localStorage, server, owner))
      if (!item.blocked && item.next && !active.has(keyFor(server, owner, item.id))) write({ ...item, next: 0 });
    pump();
  }
  window.addEventListener("glimpse-queue", pump);
  window.addEventListener("online", reconnect);
  document.addEventListener("visibilitychange", pump);
  prune(app);
  const timer = setInterval(pump, 10000);
  pump();
  return { retry, stop() {
    stopped = true;
    clearInterval(timer);
    window.removeEventListener("glimpse-queue", pump);
    window.removeEventListener("online", reconnect);
    document.removeEventListener("visibilitychange", pump);
  } };
}
