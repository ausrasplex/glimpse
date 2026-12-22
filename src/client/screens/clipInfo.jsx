import { NativeSequence } from "./nativeSequence.jsx";
import React, { useEffect, useState } from "react";
import { useApp } from "../store.jsx";
import { Sheet, Confirm } from "../ui.jsx";
import { Icon } from "../icons.jsx";
import { gb, fmtSec, fullDay } from "../util.js";
import * as S from "../sel.js";
import { activities } from "../../shared/logs";

const options = {
  hdr: ["Reprocess HDR", "Check the original for HLG or PQ. Skip it if neither is detected."],
  videos: ["Rebuild playback", "Recreate playback and previews from the original, including SDR videos. HDR conversion requires HDR tags."],
  thumbnails: ["Regenerate thumbnails", "Refresh the filmstrip and project thumbnails from current playback. Keep the video unchanged."]
};
const local = value => new Date(value).toLocaleString();
const colour = t => ({ "arib-std-b67": "HLG · HDR", smpte2084: "PQ · HDR", bt709: "BT.709 · SDR" }[t] || t || "Not recorded");
function Rows({ items }) {
  return <div className="stack gap8">{items.map(([key, value]) => value != null && value !== "" ?
    <div key={key} className="hrow between gap12" style={{ alignItems: "baseline", fontSize: 13 }}>
      <span className="muted" style={{ flexShrink: 0 }}>{key}</span>
      <span className="num" style={{ textAlign: "right", overflowWrap: "anywhere", minWidth: 0 }}>{value}</span>
    </div> : null)}</div>;
}

export function ClipInfoButton({ onClick, style }) {
  return <button className="iconbtn" aria-label="Clip information" onClick={onClick}
    style={{ width: 40, height: 40, border: "1px solid var(--line)", ...style }}><Icon name="info" size={20} /></button>;
}

export function ClipInfo({ entry, clip, onClose }) {
  const { m, start, end, len } = clip;
  const { db, me, act } = useApp();
  const [info, setInfo] = useState(null);
  const [error, setError] = useState("");
  const [confirmShare, setConfirmShare] = useState(false);
  const [choice, choose] = useState(null);
  const [pending, setPending] = useState(false);
  const [run, setRun] = useState(null);
  const [revision, reload] = useState(0);
  const task = db.admin?.maintenance;
  const result = run && task?.run === run ? task : null;
  const last = info?.last;
  useEffect(() => {
    let ignore = false;
    act("clipInfo", { mediaId: m.id }, { noRefresh: true, quiet: true }).then(data => {
      if (!ignore) setInfo(data);
    }).catch(e => {
      if (!ignore) setError(e.message === "Unknown action." ? "Update the Glimpse server to see processing details." : e.message);
    });
    return () => { ignore = true; };
  }, [act, m.id, task?.active, task?.run, revision]);

  async function share(enabled) {
    if (pending) return;
    setConfirmShare(false);
    setPending(true);
    setError("");
    try {
      await act("setOriginalSharing", { entryId: entry.id, mediaId: m.id, enabled }, { quiet: true });
    } catch (e) { setError(e.message); }
    finally { setPending(false); }
  }
  async function submit() {
    if (pending || !choice || task?.active) return;
    setPending(true);
    choose(null);
    setError("");
    try {
      const response = await act("adminReprocessClip", { mediaId: m.id, mode: choice }, { quiet: true });
      setRun(response.run);
    } catch (e) { setError(e.message); }
    finally { setPending(false); }
  }
  const message = pending ? "Starting…" : result?.active ? "Reprocessing this upload…" :
    task?.active ? "Media maintenance is running." :
    result?.failed ? "Reprocessing failed. Check the server logs." :
    result?.skipped ? "Skipped. Playback was unchanged." :
    result?.updated ? "Reprocessing complete." : result?.state;
  return <>
  <Sheet open onClose={onClose} title="Clip information" right={
    <button className="iconbtn" aria-label="Close information" onClick={onClose}><Icon name="close" size={16} /></button>}>
    <div className="stack gap14">
      <Rows items={[
        ["Project", S.project(db, entry.projectId)?.name], ["Entry", fullDay(entry.date)],
        ["Selection", fmtSec(start) + " – " + fmtSec(end) + " · " + len.toFixed(1) + "s"],
        ["Clip audio", info?.audioCodec === "None" ? "No audio track" : entry.muted ? "Muted" : "Unmuted"],
        ["Filmed", m.takenAt ? local(m.takenAt) : m.takenDay && fullDay(m.takenDay)],
        ["Uploaded", m.createdAt && local(m.createdAt)], ["Uploaded by", S.user(db, m.ownerId)?.name]
      ]} />
      <NativeSequence entries={[entry]} />
      {m.ownerId === me.id && typeof entry.shareOriginal === "boolean" && (entry.shareOriginal || info?.original) &&
        <div className="stack gap6">
          <button className="btn outline sm" disabled={pending}
            onClick={() => entry.shareOriginal ? share(false) : setConfirmShare(true)}>
            {entry.shareOriginal ? "Stop sharing original" : "Share original with project"}
          </button>
          <span className="small muted">{entry.shareOriginal ?
            "Active members can access the complete upload. Stopping blocks new requests, but cannot recall saved copies." :
            "Original sharing is off for this entry. Members can still watch the playback copy."}</span>
        </div>}
      {m.ownerId !== me.id && entry.shareOriginal === false &&
        <span className="small muted">The uploader can enable original playback for this entry in Clip information.</span>}
      <span className="sec">Original video</span>
      <Rows items={[
        ["Filename", info?.fileName], ["Duration", fmtSec(m.duration)], ["Resolution", m.width && m.height ? m.width + " × " + m.height : null],
        ["Orientation", m.orient], ["Rotation", info?.rotation != null ? info.rotation + "°" : null],
        ["Frame rate", info?.frameRate && info.frameRate + " fps"], ["Format", info?.mime],
        ["Video codec", info?.codec], ["Audio codec", info?.audioCodec], ["Pixel format", info?.pixelFormat],
        ["Colour transfer", colour(info?.transfer)], ["Primaries", info?.primaries], ["Colour space", info?.space],
        ["Original size", info?.size ? gb(info.size) : null], ["Playback & previews", info && gb(info.derivedSize)], ["Status", m.status]
      ]} />
      {info && !info.transfer && <span className="small muted">No recent colour data. An HDR check reads the original’s tags, even if it skips conversion.</span>}
      {!info && !error && <span role="status">Loading details…</span>}
      {info && <div className="stack gap8">
        <span className="sec">Latest processing</span>
        {last ? <Rows items={[
          [activities[last.activity] || last.activity, last.status], ["Started", local(last.startedAt)],
          ["Processing time", last.elapsed != null ? (last.elapsed / 1000).toFixed(2) + "s" : null],
          ["Encoder", last.encoder], ["Diagnosis", last.error]
        ]} /> : <span className="small muted">No recent processing record.</span>}
        {last?.activity === "hdr" && last.status === "skipped" && info.transfer && !["arib-std-b67","smpte2084"].includes(info.transfer) &&
          <span className="small muted">No HLG or PQ tag was found on the original.</span>}
      </div>}
      {error && <div role="alert" className="stack gap8"><span>{error}</span>
        <button className="chipbtn" onClick={() => { setError(""); reload(n => n + 1); }}>Refresh details</button></div>}
      {me.role === "ADMIN" && info && m.status === "READY" &&
        <div className="stack gap8">
          <span className="sec">Reprocess</span>
          {message && <span role="status" className="small">{message}</span>}
          {Object.entries(options).map(([mode, [label, detail]]) =>
            <button key={mode} className="row" style={{ background: "var(--raised)", borderRadius: 12 }}
              disabled={pending || task?.active || !(mode === "thumbnails" ? info.playback : info.original)}
              onClick={() => choose(mode)}>
              <span className="grow"><span className="t">{label}</span><span className="s" style={{ lineHeight: 1.4 }}>{detail}</span></span>
              <Icon name="chevR" size={16} />
            </button>)}
        </div>}
    </div>
  </Sheet>
    <Confirm open={confirmShare} title="Share the complete original?" confirm="Share original"
      onClose={() => setConfirmShare(false)} onConfirm={() => share(true)}
      body={"Current and future active members of " + (S.project(db, entry.projectId)?.name || "this project") +
        " can stream and save the full upload, including footage outside the trim, original audio and embedded metadata. This applies only to this entry."} />
    <Confirm open={!!choice} title={options[choice]?.[0] + "?"} confirm="Reprocess" onClose={() => choose(null)} onConfirm={submit}
      body="This applies to one uploaded video in every project that uses it. The original and each project's trim points stay unchanged." />
  </>;
}
