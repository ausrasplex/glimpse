import { nativeTrim } from "../nativeTrim";
import { TrimStrip } from "./trimStrip.jsx";
import React from "react";
import { useApp, live } from "../store.jsx";
import { resumableUpload, savePending, clearPending, latestPending, uploadState } from "../resumable.js";
import { kindOfFile, ACCEPT, clipMaxOf } from "../../shared/media";
import { filmedDay } from "../filmed.js";
import { queueCapture } from "../outbox.js";
import { app, phone, localUrl, haptic } from "../platform.js";
import { PhoneGallery } from "./gallery.jsx";
import { Icon } from "../icons.jsx";
import { Screen, TopBar, Steps, ClipView, Thumb, DateSheet, Swatches, Opts, Choice, Redirect } from "../ui.jsx";
import * as S from "../sel.js";
import { todayKey, relDay, dayLabel, fmtSec, GRADS, PALETTE, clamp, uid, hexA } from "../util.js";

const { useState, useEffect, useRef } = React;

// Grab still frames from a local video file, for the filmstrip while the upload runs.
// onEach(i, frame) hands each frame over as it arrives, so the strip fills in rather than appearing all at once.
export function grabFrames(url, times, w, onEach) {
  // A video from the phone (the app): Android pulls the frames straight from the file, much faster than seeking here.
  // A few at a time, so the strip fills in as it goes and the phone's video decoder is free in between for the preview.
  const fromPhone = phone && phone.frames && typeof url === "string" ? /^\/_glimpse_media_\/\?uri=(.+)$/.exec(url) : null;
  if (fromPhone) {
    const uri = decodeURIComponent(fromPhone[1]);
    const out = [];
    const BATCH = onEach ? 4 : times.length;
    const step = (i) => {
      if (i >= times.length) return Promise.resolve(out);
      return phone.frames(uri, times.slice(i, i + BATCH), w || 120).then((f) => {
        f.forEach((x, k) => { out[i + k] = x; if (onEach) onEach(i + k, x); });
        return step(i + BATCH);
      }, () => out);
    };
    return step(0);
  }
  return new Promise((resolve) => {
    const v = document.createElement("video");
    v.muted = true; v.playsInline = true; v.preload = "auto"; v.src = url;
    const out = [];
    let i = 0;
    const c = document.createElement("canvas");
    const next = () => {
      if (i >= times.length) { resolve(out); return; }
      try { v.currentTime = Math.min(times[i], Math.max(0, (v.duration || 1) - 0.05)); } catch (e) { resolve(out); }
    };
    v.onloadeddata = () => { const r = (v.videoHeight || 16) / (v.videoWidth || 9); c.width = w || 120; c.height = Math.round((w || 120) * r); next(); };
    v.onseeked = () => {
      let x = null;
      try { c.getContext("2d").drawImage(v, 0, 0, c.width, c.height); x = c.toDataURL("image/jpeg", 0.7); } catch (e) { /* leave a gap */ }
      out.push(x); if (onEach) onEach(i, x);
      i++; next();
    };
    v.onerror = () => resolve(out);
    setTimeout(() => resolve(out), 20000);
  });
}

// Frames for the trim strip from the server's 20-frame strip image.
const stripFrames = (url, n) => Array.from({ length: n }, (_, i) => "url(" + url + ") " + (i / (n - 1) * 100).toFixed(3) + "% 0 / " + n * 100 + "% 100% no-repeat");

export const ORIENT_BOX = { portrait: { w: 210, h: 340 }, landscape: { w: 320, h: 180 }, square: { w: 250, h: 250 } };
const orientOf = (w, h) => (!w || !h ? "portrait" : Math.abs(w - h) / Math.max(w, h) < 0.08 ? "square" : w > h ? "landscape" : "portrait");

// Uploads keep running while the person trims. Keyed by the draft's local id.
export const uploads = {};
function startUpload(key, file, type, setDraft, resume) {
  const job = { file, pct: 0, mediaId: null, error: null, uploadId: resume ? resume.uploadId : null };
  const mine = (o) => setDraft((cur) => (cur && cur.liveId === key ? Object.assign({}, cur, o) : cur));
  const up = resumableUpload(file, type, {
    onStart: (st) => {
      job.session = st;
      job.uploadId = st.uploadId;
      if (job.queued) { job.onSession?.(st); return; }
      mine({ uploadId: st.uploadId });
      if (!resume) savePending({ uploadId: st.uploadId, mediaId: st.mediaId, file, type, draft: null });
    },
    onProgress: (p) => { job.pct = p; mine({ uploadPct: p }); },
    onWaiting: (w) => mine({ uploadWaiting: w })
  }, resume);
  job.cancel = up.cancel;
  job.promise = up.promise.then((mid) => { job.mediaId = mid; return mid; }).catch((e) => { job.error = e.message; throw e; });
  job.promise.catch(() => {});
  job.promise.then((mid) => mine({ mediaId: mid, uploadPct: 1, uploadWaiting: false }), (e) => mine({ uploadErr: e.message }));
  uploads[key] = job;
  return job;
}
// Stop a draft's upload and forget it (cancelled, or a different file was chosen).
function abandon(d) {
  const job = d && uploads[d.liveId];
  if (job && !job.mediaId && job.cancel) job.cancel();
  const upId = (d && d.uploadId) || (job && job.uploadId);
  if (upId) clearPending(upId);
}

// What a draft keeps when a different file is chosen: where it's going and where to return.
const keep = (x) => ({ date: x.date, presetProjectId: x.presetProjectId, returnTo: x.returnTo, replaceEntryId: x.replaceEntryId });

// The day a picked file was filmed: the server's reading once it has one, else the browser's quick guess.
const filmedOf = (db, d) => { const m = d.mediaId ? S.media(db, d.mediaId) : null; return (m && m.takenDay) || d.filmedHint || null; };

// Offers to file the glimpse on the day it was filmed, when that isn't the entry's day. Never changes the date by itself.
const filmedOffer = (db, d) => { const day = filmedOf(db, d); return day && !d.dateChecked && day !== (d.date || todayKey()) && day <= todayKey() ? day : null; };
function FilmedBanner({ d, setDraft, style }) {
  const { db } = useApp();
  const day = filmedOffer(db, d);
  const entry = d.date || todayKey();
  if (!day) return null;
  const set = (o) => setDraft((cur) => Object.assign({}, cur, { dateChecked: true }, o));
  return (
    <div role="status" className="stack gap10" style={{ ...style, padding: 14, borderRadius: 14, background: "radial-gradient(circle at 0% 0%, var(--accent-soft), transparent 70%), var(--surface)", border: "1px solid var(--accent)" }}>
      <span style={{ fontSize: 13.5, lineHeight: 1.4 }}><strong>Filmed on {dayLabel(day)}.</strong> <span className="muted">Save it to that day instead?</span></span>
      <div className="grid2" style={{ gap: 8 }}>
        <button className="chipbtn" style={{ background: "var(--accent)", color: "var(--accent-ink)", borderColor: "var(--accent)", fontWeight: 700 }} onClick={() => set({ date: day })}>Use {dayLabel(day)}</button>
        <button className="chipbtn" onClick={() => set({})}>Keep {dayLabel(entry)}</button>
      </div>
    </div>
  );
}

// After a reload: offer to carry on with a glimpse whose upload or steps weren't finished. Once per page load.
let offered = false;
export function useResumeOffer() {
  const { db, draft, setDraft, nav, toast } = useApp();
  useEffect(() => {
    if (db.offline || offered || draft) return;
    offered = true;
    latestPending().then((rec) => {
      if (!rec) return;
      toast("You have an unfinished glimpse", { label: "Continue", run: () => resumeSaved(rec, setDraft, nav, toast) });
    });
  }, []);
}
async function resumeSaved(rec, setDraft, nav, toast) {
  const d = Object.assign({}, rec.draft, { uploadErr: null, uploadWaiting: false });
  const key = d.liveId || uid("v");
  d.liveId = key;
  if (!d.mediaId && !rec.file) {
    // The file was too big to keep in the browser: only usable if the server already has all of it.
    const st = await uploadState(rec.uploadId);
    if (!st || !st.done) { clearPending(rec.uploadId); toast("That upload can't continue without the file. Choose it again.", null, "warn"); return; }
    d.mediaId = st.mediaId;
  }
  if (d.source === "file" && d.kind === "video") {
    if (rec.file) live.video[key] = localUrl(rec.file); else d.source = "server";
  }
  setDraft(d);
  if (!d.mediaId) startUpload(key, rec.file, rec.type, setDraft, { uploadId: rec.uploadId, mediaId: rec.mediaId });
  nav.go("capture");
}

// Server-side steps (upload, Immich copy, playback copy) shown while a file is prepared.
function Preparing({ draft, media }) {
  const up = draft.uploadPct == null ? 1 : draft.uploadPct;
  const proc = media ? (media.status === "READY" ? 1 : (media.progress || 0) / 100) : 0;
  const steps = draft.immichId
    ? [["Copying from Immich", media && media.status !== "UPLOADING" ? 1 : proc], ["Making a playback copy", media && media.status === "PROCESSING" ? proc : media && media.status === "READY" ? 1 : 0]]
    : draft.kind === "photo" ? [["Uploading the photo", up], ["Preparing it for display", up < 1 ? 0 : proc]]
      : [["Uploading the original", up], ["Making a playback copy", up < 1 ? 0 : proc]];
  const failed = (media && media.status === "FAILED") || !!draft.uploadErr;
  return (
    <div className="stack gap20" style={{ padding: "40px 22px" }}>
      <div className="stack gap10" style={{ alignItems: "center", textAlign: "center" }}>
        <span style={{ width: 60, height: 60, borderRadius: "50%", background: failed ? "rgba(224,120,110,0.14)" : "var(--accent-soft)", display: "flex", alignItems: "center", justifyContent: "center" }}><Icon name={failed ? "alert" : draft.immichId ? "image" : "refresh"} size={26} color={failed ? "#F0A49C" : "var(--accent)"} /></span>
        <span style={{ fontSize: 17, fontWeight: 700 }}>{failed ? "That file couldn't be used" : "Getting your " + (draft.kind === "photo" ? "photo" : "video") + " ready"}</span>
        <span className="muted ellipsis" style={{ fontSize: 13, maxWidth: 280 }}>{failed ? (draft.uploadErr || media.error) : draft.fileName || ""}</span>
      </div>
      {!failed ? (
        <div className="card flush list">
          {steps.map((st) => {
            const p = Math.max(0, Math.min(1, st[1]));
            return (
              <div key={st[0]} className="stack gap8" style={{ padding: "13px 14px" }}>
                <div className="hrow between"><span style={{ fontSize: 13.5, fontWeight: 600, color: p > 0 ? "var(--fg)" : "var(--faint)" }}>{st[0]}</span><span className="small num" style={{ color: p >= 1 ? "var(--ok)" : "var(--muted)" }}>{p >= 1 ? "Done" : p > 0 ? Math.round(p * 100) + "%" : "Waiting"}</span></div>
                <div style={{ height: 4, borderRadius: 2, background: "var(--line)" }}><div style={{ height: 4, borderRadius: 2, width: p * 100 + "%", background: p >= 1 ? "var(--ok)" : "var(--accent)", transition: "width .3s" }} /></div>
              </div>
            );
          })}
        </div>
      ) : null}
      {draft.uploadWaiting && !draft.uploadErr ? <span className="small" style={{ textAlign: "center", color: "#BDB7AD" }}>Waiting for a connection. The upload continues by itself.</span> : null}
      {!failed && draft.uploadPct != null && draft.uploadPct < 1 ? <span className="small faint" style={{ textAlign: "center" }}>{draft.bg ? "It keeps uploading if you leave Glimpse." : "Keep Glimpse open until the upload finishes."}</span> : null}
      {!failed && draft.kind !== "photo" ? <span className="small faint" style={{ lineHeight: 1.5, textAlign: "center" }}>This video is in a format some browsers can't play (often iPhone HEVC). Glimpse keeps your original untouched for mashes and makes a small copy that plays anywhere.</span> : null}
    </div>
  );
}

// Shrink a picked photo for an instant preview. Returns null if the browser can't open it (HEIC).
function loadPhoto(file) {
  return new Promise((resolve) => {
    const url = localUrl(file);
    const img = new Image();
    img.onload = () => {
      const max = 720, k = Math.min(1, max / Math.max(img.width, img.height));
      const c = document.createElement("canvas"); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
      resolve({ data: c.toDataURL("image/jpeg", 0.78), w: img.width, h: img.height });
    };
    img.onerror = () => resolve(null);
    img.src = url;
  });
}
export const MOTIONS = [{ id: "in", label: "Zoom in" }, { id: "out", label: "Zoom out" }, { id: "pan", label: "Pan" }, { id: "still", label: "Still" }];
export const photoDraft = (o) => Object.assign({ source: "photo", kind: "photo", duration: 10, start: 0, len: 2, motion: "in", orient: "portrait" }, o);

// Take Glimpse opens the camera; Browse files opens the phone's gallery or file picker, limited to videos and photos.
function SourcePicker({ onFile, onPhoto, date, canUseNative }) {
  const [nativeEditor, setNativeEditor] = useState(false);
  const { db, me, nav, toast } = useApp();
  useResumeOffer();
  const cam = useRef(null);
  const ref = useRef(null);
  const [gallery, setGallery] = useState(false);
  const im = db.server.immich || {};
  const picked = (f) => {
    const k = kindOfFile(f.name, f.type);
    if (!k) { toast("That isn't a video or photo Glimpse can use.", null, "warn"); return; }
    if (db.offline && (!f.uri || k.kind !== "video")) {
      toast("Choose a phone video for offline capture.", null, "warn");
      return;
    }
    if (k.kind === "video") onFile(f, k.type, nativeEditor); else onPhoto(f, k.type);
  };
  const take = (e) => { const f = e.target.files && e.target.files[0]; e.target.value = ""; if (f) picked(f); };
  const film = () => {
    haptic("tap");
    if (!phone) { if (cam.current) cam.current.click(); return; }
    phone.record().then((f) => { if (f) picked(f); }).catch((e) => toast(e.message || "Couldn't open the camera.", null, "warn"));
  };
  if (gallery) return <PhoneGallery date={date} onPick={(f) => { haptic("tap"); setGallery(false); picked(f); }} onClose={() => setGallery(false)} videosOnly={db.offline} onBrowse={db.offline ? null : () => { setGallery(false); if (ref.current) ref.current.click(); }} />;
  return (
    <div className="stack gap14" style={{ padding: "26px 20px" }}>
      {canUseNative && phone?.editMoment && (
        <label className="row gap12" style={{ padding: "10px 4px" }}>
          <input type="checkbox" checked={nativeEditor} onChange={e => setNativeEditor(e.target.checked)}
            style={{ width: 20, height: 20, flexShrink: 0, accentColor: "var(--accent)" }} />
          <span className="stack gap6"><strong>Use native video editor</strong>
            <span className="small muted">Choose this for clip-only export from the camera or phone gallery. The standard editor uploads the original.</span>
          </span>
        </label>
      )}
      <div className="stack gap12" style={{ alignItems: "center", textAlign: "center", padding: "34px 20px", borderRadius: 20, border: "1.5px dashed var(--line-strong)" }}>
        <span style={{ width: 60, height: 60, borderRadius: "50%", background: "var(--accent-soft)", display: "flex", alignItems: "center", justifyContent: "center" }}><Icon name="camera" size={28} color="var(--accent)" /></span>
        <span style={{ fontSize: 16, fontWeight: 700 }}>Film a moment</span>
        <span className="muted" style={{ fontSize: 12.5, lineHeight: 1.45, maxWidth: 260 }}>Opens your camera. You'll pick the second you want to keep next.</span>
        <button className="pill" style={{ marginTop: 4 }} onClick={film}><Icon name="camera" size={15} stroke={2.2} />Take Glimpse</button>
        <input ref={cam} type="file" accept="video/*" capture="environment" hidden onChange={take} />
      </div>
      {phone ? (
        <div className="stack gap6">
          <button className="btn outline" onClick={() => setGallery(true)}><Icon name="image" size={16} />Choose from gallery</button>
          <span className="small faint" style={{ textAlign: "center" }}>{db.offline ? "Phone videos" : "Your photos and videos"} by day{date ? ", starting at " + dayLabel(date) : ""}.</span>
          {!db.offline && <button className="btn outline" style={{ marginTop: 8 }} onClick={() => ref.current && ref.current.click()}><Icon name="folder" size={16} />Browse files instead</button>}
        </div>
      ) : (
        <div className="stack gap6">
          <button className="btn outline" onClick={() => ref.current && ref.current.click()}><Icon name="image" size={16} />Browse files</button>
          <span className="small faint" style={{ textAlign: "center" }}>Choose a video or photo from your gallery or files.</span>
        </div>
      )}
      <input ref={ref} type="file" accept={ACCEPT} hidden onChange={take} />
      {im.on ? <button className="btn outline" onClick={() => { if (!me.immich) { toast("Connect your Immich account in Profile first", { label: "Profile", run: () => nav.go("profile") }); return; } nav.go("immich"); }}><Icon name="image" size={16} />Choose from Immich</button> : null}
    </div>
  );
}

const LENGTHS = [1, 1.5, 2, 2.5];

export function Trim({ params }) {
  const { db, act, refresh, nav, draft, setDraft, me, toast } = useApp();
  const editing = params.entryId ? S.entry(db, params.entryId) : null;
  const [frames, setFrames] = useState([]);
  const [playing, setPlaying] = useState(true);
  const [scope, setScope] = useState("project");
  const [busy, setBusy] = useState(false);
  // The preview has shown its first frame: the filmstrip starts after, so the two don't fight over the phone's decoder.
  const [shown, setShown] = useState(false);
  const head = useRef(null);
  const [customLength, setCustomLength] = useState(null);
  const [scrubbing, setScrubbing] = useState(false);
  const d = draft || {};
  const media = d.mediaId ? S.media(db, d.mediaId) : null;
  const waiting = d.source === "server" && !(media && media.status === "READY" && d.duration);
  // Replacing the video behind an existing entry: same steps, no note, and the day stays as it is.
  const replacing = !editing && d.replaceEntryId ? S.entry(db, d.replaceEntryId) : null;
  const sub = replacing ? "Replace video · " + S.project(db, replacing.projectId).name + " · " + relDay(replacing.date) : "New entry · Step 1 of 2";
  const cancelLabel = replacing ? "Cancel replacing" : "Cancel new entry";

  // When adjusting an existing entry, start from its clip.
  useEffect(() => {
    if (!editing) return;
    const c = S.clipOf(db, editing);
    setDraft({ source: c.m.kind === "photo" ? "photo" : "server", mediaId: c.m.id, grad: c.m.grad, thumb: c.m.thumb, duration: c.m.duration, start: c.start, len: c.len, editEntryId: editing.id, orient: c.m.orient || "portrait", kind: c.m.kind, motion: c.m.motion });
  }, []);

  // Server-prepared media (converted video, HEIC photo, Immich): pick up its details once it's ready.
  useEffect(() => {
    if (!media || d.source !== "server" || media.status !== "READY" || d.duration) return;
    const dur = media.duration || 10;
    if (media.kind === "photo") setDraft((cur) => Object.assign({}, cur, photoDraft({ mediaId: media.id, thumb: media.thumb, orient: media.orient, grad: media.grad, immichId: cur.immichId, date: cur.date, presetProjectId: cur.presetProjectId, returnTo: cur.returnTo, replaceEntryId: cur.replaceEntryId, fileName: cur.fileName })));
    else setDraft((cur) => Object.assign({}, cur, { duration: dur, start: +Math.min(dur * 0.2, Math.max(0, dur - 1)).toFixed(1), len: Math.min(1, dur), orient: media.orient, kind: "video" }));
  }, [media && media.status, d.source]);
  useEffect(() => {
    if (d.source === "server" && d.mediaId && !media) refresh();
  }, [d.mediaId]);

  // Filmstrip: local frames while the upload runs, otherwise the server's strip image.
  // Local frames wait for the preview to show (or 1.5s, if it doesn't), then fill in a few at a time.
  const local = d.source === "file" && !!live.video[d.liveId];
  // A failed phone preview must not keep winning over a ready server copy.
  // Keep the upload ID and selection intact even if conversion is still pending.
  const [failedUrl, setFailedUrl] = useState(null);
  const [blocked, setBlocked] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const useLocal = local && !d.previewFailed;
  const previewUrl = useLocal ? live.video[d.liveId] : media?.src;
  const unavailable = !!previewUrl && failedUrl === previewUrl;
  const fallbackPending = d.previewFailed && !previewUrl;
  const failPreview = reason => {
    if (reason === "blocked") { setPlaying(false); setBlocked(true); return; }
    if (useLocal) {
      setDraft(cur => cur?.liveId === d.liveId ? { ...cur, previewFailed: true } : cur);
      if (!media?.src && !db.offline) refresh();
    } else setFailedUrl(previewUrl);
  };
  const retryPreview = () => {
    setAttempt(n => n + 1);
    setFailedUrl(null);
    setBlocked(false);
    setPlaying(true);
    if (!media?.src && local) setDraft(cur => ({ ...cur, previewFailed: false }));
    if (!db.offline) refresh();
  };
  useEffect(() => {
    setBlocked(false);
    setFailedUrl(null);
    setPlaying(true);
  }, [d.liveId]);
  const grabbing = useRef(null);
  useEffect(() => {
    if (!d.source || d.kind === "photo") return;
    if (!local) { if (media && media.strip) setFrames(stripFrames(media.strip, 20)); return; }
    if (grabbing.current === d.liveId) return;
    const key = d.liveId;
    const go = () => {
      if (grabbing.current === key) return;
      grabbing.current = key;
      const n = 20; const times = []; for (let i = 0; i < n; i++) times.push((i + 0.5) * d.duration / n);
      const got = [];
      grabFrames(live.video[key], times, 60, (i, x) => { if (grabbing.current !== key) return; got[i] = x ? "url(" + x + ") center/cover" : null; setFrames(got.slice()); });
    };
    const t = setTimeout(go, shown ? 150 : 1500);
    return () => clearTimeout(t);
  }, [d.source, d.liveId, media && media.strip, shown]);
  // A different video, or leaving: stop filling the strip with the old one's frames.
  useEffect(() => () => { grabbing.current = null; setFrames([]); setShown(false); }, [d.liveId]);

  const choosing = useRef(false);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  const onFile = async (f, type, nativeEditor = false) => {
    if (choosing.current) return;
    let choice, chosenDate;
    if (nativeEditor && phone?.editMoment && f.uri && !replacing && !editing) {
      choosing.current = true;
      const maximum = Math.floor(clipMaxOf(db.server.clipLimit) * 10);
      try {
        const day = await filmedDay(f, "video");
        const entry = d.date || todayKey();
        const offer = day && day !== entry && day <= todayKey();
        const dates = { ...(day && { filmedOn: dayLabel(day) }), ...(offer && { filmedLabel: dayLabel(day), entryLabel: dayLabel(entry) }) };
        const result = await phone.editMoment(f.uri, maximum, -1, 10, false, dates);
        choice = nativeTrim(result, maximum);
        if (offer && [1, 2].includes(result?.dateChoice)) chosenDate = result.dateChoice === 1 ? day : entry;
      } catch {
        if (mounted.current) toast("Couldn’t open the video editor. Nothing was uploaded.", null, "warn");
        return;
      } finally { choosing.current = false; }
      if (!mounted.current || choice?.action === "cancel") return;
      if (choice.file) {
        // Retain the recorded day and orientation, but only pass the exported file to the uploader.
        f = { ...choice.file, taken: f.taken, width: f.width, height: f.height, kind: "video" };
        type = f.type;
      }
    }
    abandon(draft);
    const url = localUrl(f);
    const key = uid("v");
    live.video[key] = url;
    const base = keep(draft || {});
    if (chosenDate) Object.assign(base, { date: chosenDate, dateChecked: true });
    const job = db.offline
      ? (uploads[key] = { file: f, deferred: true })
      : startUpload(key, f, type || f.type, setDraft);
    job.promise?.then(() => refresh(), () => {});
    // Standard editing can continue during the upload.
    setDraft(Object.assign({}, base, { source: "opening", liveId: key, kind: "video", fileName: f.name, size: f.size, uploadPct: job.pct, uploadId: job.uploadId, mediaId: job.mediaId, bg: !!f.uri }));
    const mine = (o) => setDraft((cur) => (cur && cur.liveId === key ? Object.assign({}, cur, o) : cur));
    filmedDay(f, "video").then((day) => { if (day) mine({ filmedHint: day }); });
    if (choice?.selection) {
      const selected = choice.selection;
      mine({ source: "file", grad: GRADS[0], orient: orientOf(f.width, f.height), ...selected });
      if (choice.action === "confirm") {
        mine({ nativeTrim: true, projectIds: d.projectIds || [base.presetProjectId], date: base.date || todayKey() });
        noteStill(key, f.uri, selected.start, setDraft);
        nav.go("captureNote");
      }
      return;
    }
    let settled = false;
    const ready = (dur, w, h) => {
      settled = true;
      mine({ source: "file", grad: GRADS[Math.floor(Math.random() * GRADS.length)], duration: +dur.toFixed(1), start: +Math.min(dur * 0.2, Math.max(0, dur - 1)).toFixed(1), len: Math.min(1, dur), orient: orientOf(w, h) });
    };
    // The browser can't decode it (often iPhone HEVC): trim once the server has made a playback copy.
    const viaServer = () => {
      settled = true;
      if (db.offline) {
        setDraft(cur => cur?.liveId === key ? base : cur);
        toast("This video needs a connection for preview. Try a different video.", null, "warn");
        return;
      }
      delete live.video[key];
      setDraft((cur) => (cur && cur.liveId === key && cur.source !== "server" ? Object.assign({}, cur, { source: "server", duration: undefined }) : cur));
    };
    // From the phone's gallery: its length and shape are already known, so trimming opens at once, and the file isn't
    // opened a second time just to read them (the preview needs the phone's decoder and storage to itself).
    if (f.uri && f.duration > 0 && f.width && f.height) { ready(f.duration, f.width, f.height); return; }
    const v = document.createElement("video");
    v.preload = "metadata"; v.muted = true; v.src = url;
    v.onloadedmetadata = () => {
      const dur = isFinite(v.duration) && v.duration > 0 ? v.duration : 0;
      if (!dur || !v.videoWidth) { viaServer(); return; }
      if (!settled) ready(dur, v.videoWidth, v.videoHeight);
    };
    v.onerror = viaServer;
    // Still nothing after a while (a huge file the browser is slow to read): let the server prepare it.
    setTimeout(() => { if (!settled) viaServer(); }, 20000);
  };
  const onPhoto = async (f, type) => {
    abandon(draft);
    const key = uid("p");
    const base = keep(draft || {});
    setDraft(Object.assign({}, base, { source: "opening", liveId: key, kind: "photo", fileName: f.name, size: f.size, bg: !!f.uri }));
    const ph = await loadPhoto(f);
    const job = startUpload(key, f, type || f.type, setDraft);
    job.promise.then(() => refresh(), () => {});
    const up = { uploadPct: job.pct, uploadId: job.uploadId, mediaId: job.mediaId, bg: !!f.uri, filmedHint: await filmedDay(f, "photo") };
    if (ph) setDraft(Object.assign({}, base, photoDraft({ liveId: key, grad: GRADS[0], thumb: ph.data, size: f.size, fileName: f.name, orient: orientOf(ph.w, ph.h) }), up));
    else setDraft(Object.assign({}, base, { source: "server", liveId: key, kind: "photo", fileName: f.name, size: f.size }, up));
  };
  const cancel = () => { if (!editing) abandon(d); setDraft(null); nav.back(); };
  // Motion photos: swap the still for its video part (a new video the server cuts out), keeping the still to switch back to.
  const useMotion = async () => {
    setBusy(true);
    try {
      const r = await act("useMotionVideo", { mediaId: media.id });
      setDraft({ date: d.date, presetProjectId: d.presetProjectId, projectIds: d.projectIds, returnTo: d.returnTo, replaceEntryId: d.replaceEntryId, uploadId: d.uploadId, filmedHint: d.filmedHint, dateChecked: d.dateChecked, source: "server", kind: "video", mediaId: r.mediaId, fileName: d.fileName, still: d });
      refresh();
    } catch (e) { /* toast shown */ } finally { setBusy(false); }
  };
  const useStill = () => setDraft(Object.assign({}, d.still, { date: d.date, dateChecked: d.dateChecked }));

  if (!d.source && editing) return <Screen />;
  // Glimpses are added from a project, so a new one without a project goes to the project list.
  if (!editing && !d.presetProjectId && !(d.projectIds && d.projectIds.length)) return <Redirect to="projects" />;
  if (d.source === "opening") {
    return (
      <Screen>
        <TopBar title={d.kind === "photo" ? "Photo glimpse" : "Pick the moment"} sub={sub} icon="close" backLabel={cancelLabel} onBack={cancel} />
        {!replacing ? <Steps n={1} of={2} /> : null}
        <div className="stack gap10" style={{ padding: "60px 24px", alignItems: "center", textAlign: "center" }}>
          <span className="spin" style={{ width: 34, height: 34, borderRadius: "50%", border: "3px solid var(--line)", borderTopColor: "var(--accent)" }} />
          <span style={{ fontSize: 17, fontWeight: 700, marginTop: 8 }}>Opening your {d.kind === "photo" ? "photo" : "video"}</span>
          <span className="muted ellipsis" style={{ fontSize: 13, maxWidth: 280 }}>{d.fileName || ""}</span>
          {d.uploadPct != null && d.uploadPct > 0 ? <span className="small faint">Uploading · {Math.round(d.uploadPct * 100)}%</span> : <span className="small faint">The upload has started.</span>}
        </div>
      </Screen>
    );
  }
  if (waiting) {
    return (
      <Screen>
        <TopBar title={d.kind === "photo" ? "Photo glimpse" : "Pick the moment"} sub={sub} icon="close" backLabel={cancelLabel} onBack={cancel} />
        {!replacing ? <Steps n={1} of={2} /> : null}
        <div className="scroll"><Preparing draft={d} media={media} />{!editing && !replacing ? <FilmedBanner d={d} setDraft={setDraft} style={{ margin: "0 22px 22px" }} /> : null}{d.still ? <div style={{ margin: "0 22px 22px" }}><button className="btn outline" onClick={useStill}>Use the still photo instead</button></div> : null}</div>
        {media && media.status === "FAILED" || d.uploadErr ? <div style={{ padding: "12px 20px calc(22px + env(safe-area-inset-bottom, 0px))" }}><button className="btn outline" onClick={() => { abandon(d); setDraft(keep(d)); }}>Choose something else</button></div> : null}
      </Screen>
    );
  }
  if (!d.source) {
    return (
      <Screen>
        <TopBar title={replacing ? "Replace video" : "Pick the moment"} sub={sub} icon="close" backLabel={cancelLabel} onBack={cancel} />
        {!replacing ? <Steps n={1} of={2} /> : null}
        <div className="scroll"><SourcePicker canUseNative={!editing && !replacing} onFile={onFile} onPhoto={onPhoto} date={d.date} /></div>
      </Screen>
    );
  }

  const dur = d.duration;
  const start = clamp(d.start, 0, Math.max(0, dur - 0.5));
  const len = clamp(d.len, 0.5, Math.max(0.5, dur - start));
  const end = +(start + len).toFixed(1);
  const set = (o) => setDraft(Object.assign({}, d, o));
  const n = 20;
  const cell = dur / n;
  const isPhoto = d.kind === "photo";
  const m = isPhoto ? { kind: "photo", motion: d.motion, thumb: d.thumb || (media && media.thumb), grad: d.grad }
    : { grad: frames[Math.min(n - 1, Math.floor(start / cell))] || d.grad,
        liveId: useLocal ? d.liveId : null, src: unavailable ? null : media?.src, thumb: null };
  // The playhead stays between the trim handles: a frame or two past the end (or before a seek lands) doesn't show.
  const tick = (t) => { if (head.current && dur > 0) head.current.style.left = clamp((t - start) / len * 100, 0, 100) + "%"; };
  const banner = !editing && !replacing && filmedOffer(db, d);
  const box = ORIENT_BOX[d.orient || "portrait"];
  const datePrompt = !!banner && !isPhoto;
  const applyLength = () => {
    const value = Number(customLength?.replace(",", "."));
    if (customLength?.trim() && Number.isFinite(value)) {
      const length = Math.min(dur, clipMaxOf(db.server.clipLimit), Math.max(0.5, +value.toFixed(1)));
      setDraft(cur => ({ ...cur, len: length, start: Math.min(start, +(dur - length).toFixed(1)) }));
    }
    setCustomLength(null);
  };
  const othersClip = editing && editing.authorId !== me.id;
  const upPct = d.uploadPct == null ? null : d.uploadPct;

  const next = async () => {
    if (editing) {
      setBusy(true);
      try {
        if (isPhoto) { await act("savePhoto", { entryId: editing.id, len: +len.toFixed(1), motion: d.motion }); toast("Photo glimpse updated"); }
        else {
          await act("saveTrim", { entryId: editing.id, start: +start.toFixed(1), end, scope: othersClip ? "project" : scope });
          toast(scope === "project" || othersClip ? "Trim saved for " + S.project(db, editing.projectId).name + " only" : "Trim saved everywhere this clip is used");
        }
        setDraft(null); nav.back();
      } catch (e) { /* toast shown */ } finally { setBusy(false); }
      return;
    }
    if (replacing) {
      setBusy(true);
      try {
        let mid = d.mediaId;
        if (!mid) {
          const job = uploads[d.liveId];
          if (!job) throw new Error("The upload was lost. Choose the video again.");
          mid = await job.promise;
        }
        await act("replaceEntryMedia", { entryId: replacing.id, mediaId: mid, start: +start.toFixed(1), len: +len.toFixed(1), motion: d.motion || null });
      } catch (e) { setBusy(false); if (!e.status) toast(e.message, null, "warn"); return; }
      if (d.uploadId) clearPending(d.uploadId);
      haptic("success");
      toast(isPhoto ? "Photo swapped in" : "Video replaced");
      setDraft(null);
      nav.backTo(d.returnTo || "entry");
      return;
    }
    let thumb = d.thumb || (media && media.thumb) || null;
    if (useLocal) { const f = await grabFrames(live.video[d.liveId], [start + 0.05], 180); thumb = f[0] || thumb; }
    // A glimpse goes into the project it was started from.
    setDraft(Object.assign({}, d, { start: +start.toFixed(1), len: +len.toFixed(1), thumb, projectIds: d.projectIds || [d.presetProjectId], date: d.date || todayKey() }));
    nav.go("captureNote");
  };

  return (
    <Screen>
      <TopBar title={editing ? (isPhoto ? "Photo glimpse" : "Adjust trim") : isPhoto ? "Photo glimpse" : "Pick the moment"} sub={editing ? S.project(db, editing.projectId).name + " · " + relDay(editing.date) : sub} icon={editing ? "back" : "close"} backLabel={editing ? "Back" : cancelLabel} onBack={cancel} />
      {!editing && !replacing ? <Steps n={1} of={2} /> : null}
      <div className="scroll">
        <div style={{ display: "flex", justifyContent: "center", position: "relative", padding: "20px 0 0" }}>
          <ClipView key={isPhoto ? "photo" : (previewUrl || "waiting") + attempt} m={m} start={start} end={end} playing={playing && !datePrompt && !scrubbing && !unavailable && !fallbackPending} loop onPreviewFailure={isPhoto ? undefined : failPreview} onClock={tick} onShown={() => setShown(true)} muted={editing ? !!editing.muted : !!d.muted} style={{ width: box.w, height: box.h, maxWidth: "calc(100vw - 40px)", borderRadius: 18 }}>
            <div style={{ position: "absolute", inset: 0, background: "linear-gradient(to top, rgba(0,0,0,0.55), transparent 45%)", pointerEvents: "none" }} />
            <span className="hrow gap6" style={{ position: "absolute", top: 12, left: 12, padding: "3px 9px", borderRadius: 12, background: "rgba(0,0,0,0.5)", fontSize: 11, fontWeight: 600 }}><Icon name={isPhoto ? "image" : "repeat"} size={11} />{isPhoto ? "Photo · plays as a clip" : unavailable || fallbackPending ? "Still preview" : "Looping selection"}</span>
            {!editing && !replacing && !isPhoto ? <button className="iconbtn" aria-label={d.muted ? "Unmute this clip" : "Mute this clip"} aria-pressed={!!d.muted} onClick={() => { haptic("tap"); setDraft((cur) => Object.assign({}, cur, { muted: !cur.muted })); }} style={{ position: "absolute", top: 8, right: 8, width: 34, height: 34, background: "rgba(0,0,0,0.5)", border: "none", zIndex: 1 }}><Icon name={d.muted ? "mute" : "volume"} size={16} color={d.muted ? "var(--accent)" : "#F2EFE9"} /></button> : null}
            {unavailable || fallbackPending ? (
              <div role="status" className="stack gap8" style={{ position: "absolute", top: "50%", left: "50%", transform: "translate(-50%,-50%)", width: "90%", textAlign: "center", padding: 10, borderRadius: 12, background: "rgba(0,0,0,0.75)", fontSize: 13 }}>
                <span>{unavailable || d.uploadErr || media?.status === "FAILED" ? "Video preview unavailable" : "Waiting for server preview…"}</span>
                <button className="chipbtn" onClick={retryPreview}>Retry preview</button>
              </div>
            ) : <button aria-label={playing ? "Pause" : "Play"} onClick={() => { setBlocked(false); setPlaying(!playing); }} style={{ position: "absolute", top: "50%", left: "50%", transform: "translate(-50%,-50%)", width: 52, height: 52, borderRadius: "50%", background: "rgba(0,0,0,0.4)", border: "none", display: "flex", alignItems: "center", justifyContent: "center", color: "#F2EFE9", opacity: playing ? 0.35 : 1 }}><Icon name={playing ? "pause" : "play"} size={20} /></button>}
            {blocked && <span style={{ position: "absolute", bottom: "20%", width: "100%", textAlign: "center" }}>Tap play to preview</span>}
            <span className="hrow between num" style={{ position: "absolute", left: 12, right: 12, bottom: 12, fontSize: 12, fontWeight: 700 }}><span>{isPhoto ? "" : fmtSec(start)}{d.muted && !editing && !isPhoto ? " · muted" : ""}</span>{isPhoto ? <span>{len.toFixed(1)}s</span> :
              <label className="film-duration"><input aria-label="Clip length in seconds" inputMode="decimal" value={customLength ?? len.toFixed(1)}
                onFocus={e => e.target.select()} onChange={e => setCustomLength(e.target.value)}
                onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }} onBlur={applyLength} />s</label>}</span>
          </ClipView>
          {datePrompt && <div style={{ position: "absolute", inset: "20px 0 0", zIndex: 2, display: "grid", placeItems: "center", background: "rgba(0,0,0,.42)", padding: "0 16px" }}>
            <FilmedBanner d={d} setDraft={setDraft} style={{ width: "100%", maxWidth: 420 }} />
          </div>}
        </div>
        {!editing && (upPct !== null && upPct < 1 || d.uploadErr || d.immichId) ? (
          <div className="hrow wrap gap6" style={{ justifyContent: "center", marginTop: 12, padding: "0 20px" }}>
            {upPct !== null && upPct < 1 && !d.uploadErr ? <span className="tag" style={{ background: "var(--surface)", border: "1px solid var(--line)", color: "#BDB7AD" }}>{d.uploadWaiting ? "Upload paused · waiting for a connection" : "Uploading · " + Math.round(upPct * 100) + "%" + (d.bg ? "" : " · keep Glimpse open")}</span> : null}
            {d.uploadErr ? <span className="tag" style={{ background: "rgba(224,120,110,0.12)", border: "1px solid rgba(224,120,110,0.4)", color: "#F0A49C" }}>Upload failed · {d.uploadErr}</span> : null}
            {d.immichId ? <span className="tag" style={{ background: "var(--surface)", border: "1px solid var(--line)", color: "#BDB7AD" }}>From Immich{d.date ? " · " + relDay(d.date) : ""}</span> : null}
          </div>
        ) : null}
        {!editing && !datePrompt && filmedOf(db, d) ? <span className="small faint" style={{ display: "block", textAlign: "center", marginTop: 10 }}>Filmed {dayLabel(filmedOf(db, d))}</span> : null}
        {isPhoto && !editing && !replacing ? <FilmedBanner d={d} setDraft={setDraft} style={{ margin: "14px 20px 0" }} /> : null}
        {isPhoto ? (
          <div className="pad stack gap20" style={{ paddingTop: 22 }}>
            {!editing && media && media.motionVideo != null ? (
              <div className="hrow gap12" style={{ padding: "12px 14px", borderRadius: 14, background: "var(--accent-soft)", border: "1px solid var(--accent)" }}>
                <Icon name="film" size={18} color="var(--accent)" />
                <span className="stack gap2" style={{ flex: 1, minWidth: 0 }}>
                  <span style={{ fontSize: 13.5, fontWeight: 700 }}>This is a motion photo</span>
                  <span className="small muted" style={{ lineHeight: 1.4 }}>{media.motionVideo ? media.motionVideo.toFixed(1) + "s of video was" : "A short video was"} saved with it. Use that instead of the still?</span>
                </span>
                <button className="chipbtn" disabled={busy} onClick={useMotion}>Use the video</button>
              </div>
            ) : null}
            <div className="stack gap8"><span className="sec">Length</span><Opts value={+len.toFixed(1)} onChange={(l) => set({ len: l, start: 0 })} options={LENGTHS.map((l) => ({ id: l, label: l + "s" }))} /></div>
            <div className="stack gap8"><span className="sec">Movement</span><Opts value={d.motion || "in"} onChange={(v) => set({ motion: v })} options={MOTIONS} /></div>
            <span className="small faint" style={{ lineHeight: 1.45 }}>No video that day? A photo plays as a short clip with gentle movement, so the day still counts toward your streak. In a beat-synced mash, photos stretch to land on the beat.</span>
          </div>
        ) : (
          <div className="pad" style={{ paddingTop: 22 }}>
            <TrimStrip frames={frames} grad={d.grad} dur={dur} start={start} len={len}
              url={useLocal ? previewUrl : null} shown={shown} onScrub={setScrubbing}
              maxLen={clipMaxOf(db.server.clipLimit)} headRef={head}
              onChange={o => setDraft(cur => cur && { ...cur, ...o })} />
            {d.still && !editing ? <button className="btn outline sm" style={{ marginTop: 14 }} onClick={useStill}>Use the still photo instead</button> : null}
          </div>
        )}
        <div className="pad stack gap10" style={{ paddingTop: 20 }}>
          {isPhoto ? null : editing && !othersClip ? (
            <div className="stack gap8" style={{ marginTop: 6 }}>
              <span className="sec">Apply to</span>
              <Choice active={scope === "project"} onClick={() => setScope("project")} title={"Only " + S.project(db, editing.projectId).name} desc="Other projects keep their trims and thumbnails" />
              <Choice active={scope === "all"} onClick={() => setScope("all")} title="Everywhere this clip is used" desc="Reset the trim and thumbnail in every project" />
            </div>
          ) : editing ? <span className="small faint" style={{ lineHeight: 1.4 }}>As the project owner you can trim {S.firstName(S.user(db, editing.authorId))}'s clip for this project only. Their original isn't touched.</span>
            : <span className="small faint" style={{ lineHeight: 1.4 }}>This is the section used in every project unless a project overrides it.</span>}
        </div>
        <div style={{ height: 18 }} />
      </div>
      <div style={{ padding: "12px 20px calc(22px + env(safe-area-inset-bottom, 0px))", flexShrink: 0 }}>
        <button className="btn" disabled={busy || datePrompt} onClick={next}>{editing ? "Save" : replacing ? (isPhoto ? "Use this photo" : "Replace video") : "Next: note & mood"}</button>
        {!editing ? <button className="btn danger-ghost" style={{ marginTop: 4, padding: 10, fontSize: 13 }} onClick={() => { abandon(d); setDraft(keep(d)); }}>{isPhoto ? "Choose something else" : "Choose a different video"}</button> : null}
      </div>
    </Screen>
  );
}

export function MoodPicker({ ownerId, mood, onMood, custom, onCustom, customColor, onCustomColor }) {
  const { db } = useApp();
  const list = (db.moods[ownerId] || []).filter((m) => !m.hidden);
  const all = db.moods[ownerId] || [];
  const c = (custom || "").trim();
  const existing = c && all.find((m) => m.label.toLowerCase() === c.toLowerCase());
  let hash = 0; for (let i = 0; i < c.length; i++) hash = (hash * 31 + c.toLowerCase().charCodeAt(i)) % 9973;
  const used = all.map((m) => m.color);
  const free = PALETTE.filter((p) => used.indexOf(p.color) < 0);
  const pool = free.length ? free : PALETTE;
  const auto = pool[hash % pool.length].color;
  const color = existing ? existing.color : customColor || auto;
  return (
    <div className="stack gap10">
      <span className="sec">Mood</span>
      <div className="hrow wrap gap8">
        {list.map((m) => {
          const on = !c && mood === m.label;
          return <button key={m.label} className={"mood" + (on ? " on" : "")} aria-pressed={on} onClick={() => { onCustom(""); onMood(on ? null : m.label); }}><span className="dot" style={{ width: 9, height: 9, background: m.color }} />{m.label}</button>;
        })}
      </div>
      <div className="hrow gap10" style={{ padding: "11px 14px", borderRadius: 12, background: "var(--surface)", border: "1px solid var(--line)" }}>
        <Icon name="edit" size={15} color="var(--faint)" />
        <input aria-label="Your own mood" placeholder="Or type your own…" maxLength={20} value={custom || ""} onChange={(e) => { onCustom(e.target.value); onCustomColor(null); }} style={{ flex: 1, minWidth: 0, background: "transparent", border: "none", outline: "none", color: "var(--fg)", fontSize: 14 }} />
        {c ? <span className="dot" style={{ width: 12, height: 12, background: color }} /> : null}
      </div>
      {c && !existing ? (
        <div className="stack gap10" style={{ padding: "12px 14px", borderRadius: 12, background: "var(--surface-2)", border: "1px solid var(--line-soft)" }}>
          <span className="small muted">Colour for “{c}”</span>
          <Swatches value={color} onPick={onCustomColor} />
          <span className="small faint">{customColor ? "Your colour" : "Picked automatically from colours you're not using. Tap another to change"} · saved to your moods for next time</span>
        </div>
      ) : c && existing ? <span className="small faint">Already in your moods.</span> : null}
    </div>
  );
}
export function resolveMood(db, ownerId, mood, custom, customColor) {
  const c = (custom || "").trim();
  if (!c) return { mood: mood || null, newColor: null };
  const all = db.moods[ownerId] || [];
  const existing = all.find((m) => m.label.toLowerCase() === c.toLowerCase());
  if (existing) return { mood: existing.label, newColor: null };
  let hash = 0; for (let i = 0; i < c.length; i++) hash = (hash * 31 + c.toLowerCase().charCodeAt(i)) % 9973;
  const used = all.map((m) => m.color);
  const free = PALETTE.filter((p) => used.indexOf(p.color) < 0);
  const pool = free.length ? free : PALETTE;
  return { mood: c, newColor: customColor || pool[hash % pool.length].color };
}

function noteStill(key, uri, start, setDraft) {
  phone.frames(uri, [start], 180, true).then(([thumb]) => {
    if (thumb) setDraft(cur => cur?.liveId === key && cur.nativeTrim && cur.start === start ? { ...cur, thumb } : cur);
  }).catch(() => {});
}

export function NoteMood() {
  const { db, act, nav, draft, setDraft, me, toast } = useApp();
  const d = draft || {};
  const [saving, setSaving] = useState(false);
  const [note, setNote] = useState(d.note || "");
  const [mood, setMood] = useState(d.mood || null);
  const [custom, setCustom] = useState("");
  const [customColor, setCustomColor] = useState(null);
  const [dateOpen, setDateOpen] = useState(false);
  if (!d.source || !d.projectIds) return <Redirect to="capture" />;
  const date = d.date || todayKey();
  const editAgain = async () => {
    const uri = uploads[d.liveId]?.file?.uri;
    const maximum = Math.floor(clipMaxOf(db.server.clipLimit) * 10);
    const day = filmedOf(db, d);
    let choice;
    try {
      choice = nativeTrim(await phone.editMoment(uri, maximum, Math.round(d.start * 10), Math.round(d.len * 10), d.muted, day ? { filmedOn: dayLabel(day) } : {}), maximum);
    } catch { choice = { action: "standard" }; }
    if (choice.action === "cancel") return;
    setDraft(cur => cur?.liveId === d.liveId ? { ...cur, ...choice.selection, note, mood, thumb: null, nativeTrim: choice.action === "confirm" } : cur);
    if (choice.action === "standard") nav.back();
    else noteStill(d.liveId, uri, choice.selection.start, setDraft);
  };
  const names = d.projectIds.map((id) => S.project(db, id));
  const save = async () => {
    if (saving) return;
    const r = resolveMood(db, me.id, mood, custom, customColor);
    setSaving(true);
    const args = { start: d.start, len: d.len, motion: d.motion || null, muted: d.kind !== "photo" && !!d.muted,
      projectIds: d.projectIds, date: d.date || todayKey(), note, mood: r.mood, newMoodColor: r.newColor || null };
    const job = uploads[d.liveId];
    const queued = !!(app?.native && job?.file?.uri && d.kind === "video");
    let mid = d.mediaId;
    try {
      if (queued) {
        await queueCapture(app, me.id, d, job, args);
        if (job.uploadId) clearPending(job.uploadId);
        delete uploads[d.liveId];
        delete live.video[d.liveId];
      } else if (!mid) {
        if (!job) throw new Error("The upload was lost. Choose the video again.");
        mid = await job.promise;
      }
      if (!queued) await act("saveCapture", { ...args, mediaId: mid });
    } catch (e) { setSaving(false); if (!e.status) toast(e.message, null, "warn"); return; }
    if (d.uploadId) clearPending(d.uploadId);
    haptic("success");
    toast(queued ? "Queued · Track sync on Home" : "Saved to " + names[0].name + (names.length > 1 ? " + " + (names.length - 1) + " more" : "") + (d.date !== todayKey() ? " · " + relDay(d.date) : ""));
    const back = d.returnTo;
    setDraft(null);
    if (back) nav.backTo(back); else nav.reset("home");
  };
  return (
    <Screen>
      <TopBar title="Note & mood" sub="New entry · Step 2 of 2 · both optional" backLabel="Back to trim" onBack={() => { setDraft(Object.assign({}, d, { note, mood, nativeTrim: false })); nav.back(); }} />
      <Steps n={2} of={2} />
      <div className="scroll pad stack gap20" style={{ paddingTop: 20 }}>
        <FilmedBanner d={d} setDraft={setDraft} />
        <div className="hrow gap14" style={{ alignItems: "stretch" }}>
          {d.nativeTrim ? <Thumb m={d} style={{ width: 110, height: 150, borderRadius: 14 }} /> :
          <ClipView muted m={{ grad: d.grad, thumb: d.thumb, liveId: d.source === "file" && !d.previewFailed ? d.liveId : null, src: d.mediaId && S.media(db, d.mediaId) ? S.media(db, d.mediaId).src : null, kind: d.kind, motion: d.motion }} start={d.start} end={d.start + d.len} playing loop style={{ width: 110, height: 150, borderRadius: 14 }} />}
          <div className="stack gap8" style={{ flex: 1, minWidth: 0 }}>
            <div className="hrow between gap8">
              <span className="stack gap2" style={{ minWidth: 0 }}><span className="small muted">Entry date</span><span style={{ fontSize: 14, fontWeight: 700 }}>{date === todayKey() ? "Today · " + dayLabel(date) : relDay(date)}</span></span>
              <button className="chipbtn" onClick={() => setDateOpen(true)}>Change</button>
            </div>
            <span className="small faint num">{d.len.toFixed(1)}s{d.muted && d.kind !== "photo" ? " · muted" : ""}</span>
            {d.clipOnly ? <span className="small muted">Clip only · {(d.size / 1048576).toFixed(1)} MB</span> : null}
            {d.nativeTrim && !d.clipOnly && phone?.editMoment && uploads[d.liveId]?.file?.uri ? <button className="chipbtn" disabled={saving} onClick={editAgain}>Adjust moment</button> : null}
            <span className="sec" style={{ fontSize: 10.5 }}>Adding to</span>
            <div className="hrow wrap gap6">
              {names.map((p) => { const x = S.myProjects(db, me.id).find((y) => y.p.id === p.id); const col = x ? x.cat.color : "#5BA3A0"; return <span key={p.id} className="tag" style={{ background: hexA(col, 0.15), color: col, fontSize: 11.5, padding: "4px 9px" }}><span className="dot" style={{ width: 6, height: 6, background: col }} />{p.name}</span>; })}
            </div>
          </div>
        </div>
        <div className="stack gap8">
          <div className="hrow between" style={{ alignItems: "baseline" }}><label className="sec" htmlFor="en-note">Note</label><span className="tiny" style={{ color: "var(--ghost)" }}>{note.length}/280</span></div>
          <textarea id="en-note" className="input" rows="3" maxLength={280} placeholder="What happened today?" value={note} onChange={(e) => setNote(e.target.value)} style={{ fontSize: 16 }} />
        </div>
        <MoodPicker ownerId={me.id} mood={mood} onMood={setMood} custom={custom} onCustom={setCustom} customColor={customColor} onCustomColor={setCustomColor} />
        <div style={{ height: 8 }} />
      </div>
      <div className="stack gap8" style={{ padding: "12px 20px calc(22px + env(safe-area-inset-bottom, 0px))", flexShrink: 0 }}>
        <button className="btn" disabled={saving} onClick={save}><Icon name="check" size={16} stroke={2.8} />{saving ? (app?.native && uploads[d.liveId]?.file?.uri && !d.mediaId ? "Keeping a temporary copy…" : d.mediaId || d.uploadPct == null ? "Saving…" : "Finishing upload · " + Math.round((d.uploadPct || 0) * 100) + "%") : "Save entry"}</button>
        <span className="small faint" style={{ textAlign: "center" }}>{app?.native && uploads[d.liveId]?.file?.uri && d.kind === "video"
          ? "Pending videos use temporary storage until uploaded."
          : "Uploads in the background. You can leave this screen."}</span>
      </div>
      <DateSheet open={dateOpen} onClose={() => setDateOpen(false)} value={date} onPick={(k) => setDraft(Object.assign({}, d, { date: k, note, mood }))} note="Filming something you missed? File it on the day it happened." />
    </Screen>
  );
}
