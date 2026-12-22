import React, { useState } from "react";
import { app } from "../platform.js";
import { useApp } from "../store.jsx";
import { clipOf } from "../sel.js";
import { nativeSequence } from "../nativeSequence";

export function NativeSequence({ entries }) {
  const { db, me } = useApp();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  if (!app?.media?.previewSequence || db.offline || !entries.length) return null;
  const cuts = nativeSequence(entries.map(e => ({ ...clipOf(db, e), entryId: e.id, shareOriginal: e.shareOriginal, muted: e.muted })), me.id);
  if (!cuts) return entries.length === 1 && entries[0].mediaId && clipOf(db, entries[0]).m.kind === "photo" ? null :
    <span className="small muted">Phone preview needs 1–365 ready videos. Continue for the full server render.</span>;
  const shared = cuts.some(c => c.sharedEntry);
  async function open() {
    setBusy(true);
    setError("");
    try { await app.media.previewSequence(cuts); }
    catch { setError("Couldn’t open Media3. Check your connection and sign in again if needed."); }
    finally { setBusy(false); }
  }
  return <div className="stack gap6">
    <button className="btn outline sm" disabled={busy} onClick={open}>{busy ? "Opening…" : "Preview on phone · Media3"}</button>
    <span className="small muted" style={{ lineHeight: 1.45 }}>
      {cuts.some(c => !c.original) ? "Includes playback copies. Preview only." : shared ? "Includes shared originals. Preview only." : "Streams your originals. Silent test export available."} Uses data. No titles or music.
    </span>
    {error && <span role="alert" className="small">{error}</span>}
  </div>;
}
