import React, { useEffect, useState } from "react";
import { app } from "../platform.js";
import { post, useApp } from "../store.jsx";
import { Sheet, ToggleRow } from "../ui.jsx";
import { fmtDur } from "../util.js";

const size = n => n >= 1073741824 ? (n / 1073741824).toFixed(2) + " GB" : Math.ceil(n / 1048576) + " MB";

export function PhoneMash({ entries, project }) {
  const { refresh, toast, db, me } = useApp();
  const [open, show] = useState(false);
  const [job, setJob] = useState(null);
  const [error, warn] = useState("");
  const [running, run] = useState(false);
  const [status, progress] = useState("");
  const [options, set] = useState({ wifi:true, keep:false, limit:4, backup:false, sdr:false, volume:0 });
  const change = key => value => set(o => ({ ...o, [key]:value }));
  const phone = app?.media;
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => phone.mashStatus().then(r => { if (r.status) progress(r.status); }).catch(()=>{}), 600);
    return () => clearInterval(timer);
  }, [running]);
  if (!phone?.mashRequest || typeof project?.phoneMash !== "boolean" || !entries.length) return null;
  const media = new Map(db.media.map(m=>[m.id,m]));
  const shared = entries.filter(e => media.get(e.mediaId)?.ownerId !== me.id);
  const reason = entries.length>365 || entries.some(e=>media.get(e.mediaId)?.kind!=="video")
    ? "Use the server for photos or more than 365 clips."
    : shared.length && !project.phoneMash ? "The owner can enable shared phone mashes in Edit project."
    : shared.some(e=>!e.shareOriginal) ? "Some uploaders haven’t shared their originals. You can still use the server." : "";
  async function inspect() {
    show(true); warn(""); setJob(null); change("volume")(0);
    try {
      const ids = entries.map(e=>e.id).join(",");
      const { cuts } = await post("/api/phone-mash?project="+encodeURIComponent(project.id)+"&entries="+ids,{});
      const info = await phone.mashRequest({ cuts, project:project.id });
      setJob({ cuts, info, project:project.id });
    } catch(e) { warn(e.status === 404 ? "Update the Glimpse server for phone rendering." : e.message); }
  }
  async function start(offlineOnly=false) {
    if (running) return;
    run(true); warn(""); progress("Checking originals…");
    try {
      const result = await phone.mashRequest({ cuts:job.cuts, project:job.project, ...options, offlineOnly },true);
      show(false);
      toast(offlineOnly ? "My videos are available offline" : result.retentionFailed ? "Saved locally. Couldn’t keep all originals." : result.uploaded ? "Saved to phone and private mashes" : options.backup ? "Saved locally. Backup failed." : "Mash saved locally");
      if (result.uploaded) refresh();
    } catch(e) { warn(e.message); }
    finally { run(false); }
  }
  const info = job?.info;
  const required = info && info.bytes + info.output + (options.volume===0 && !options.tree ? info.output : 0);
  const blocked = info && (required > (info.space[options.volume] || 0) ? "Choose a drive with more free space."
    : options.keep && info.used+info.retain>options.limit*1073741824 ? "Increase the cache limit or turn off retention." : "");
  return <div className="stack gap8">
    <button className="btn" disabled={!!reason} onClick={inspect}>Render on this phone</button>
    <span className="small muted">{reason || "Media3 · Saved trims and clip audio. Continue below for server rendering with music, dates and styling."}</span>
    <Sheet open={open} title="Render on this phone" onClose={()=>{ if (!running) show(false); }}>
      {running ? <div className="stack gap12"><b role="status">{status}</b><span>Keep Glimpse open until saving finishes.</span>
        <button className="btn outline" onClick={()=>phone.cancelMash()}>Cancel</button></div> :
      <div className="stack gap16">
        {!info && !error && <span>Checking originals and free space…</span>}
        {info && <>
          <div className="card stack gap8" style={{padding:16}}>
            {[["Selection",job.cuts.length+(job.cuts.length===1 ? " clip · " : " clips · ")+fmtDur(job.cuts.reduce((s,c)=>s+c.to-c.from,0)/1000)],
              ["Originals on phone",info.local+" of "+info.total],["Download",(info.total-info.local)+(info.total-info.local===1 ? " file · " : " files · ")+size(info.bytes)],
              ["Estimated space",size(required)],["Available",size(info.space[options.volume]||0)],
              ["Output","1080 × 1920 · MP4"]].map(([k,v])=><div className="hrow between" key={k}><span className="small muted">{k}</span><b>{v}</b></div>)}
          </div>
          <span className="small muted">Portrait with bars as needed. Video and clip audio only. Shared originals are temporary, including footage outside the trim.</span>
          <ToggleRow title="Wi-Fi only" sub={info.wifi ? "Connected" : "Wi-Fi was unavailable at last check"} on={options.wifi} onChange={change("wifi")} />
          <ToggleRow title="Convert to SDR" sub="Off requests HDR preservation where supported. Try SDR for mixed footage." on={options.sdr} onChange={change("sdr")} />
          <ToggleRow title="Back up to Glimpse" sub="Upload the finished MP4 as a private mash." on={options.backup} onChange={change("backup")} />
          <ToggleRow title="Keep my originals for reuse" sub="Keep my videos for offline viewing and future renders. Shared downloads are always removed." on={options.keep} onChange={change("keep")} />
          {options.keep && <label>Internal cache limit <select className="input" value={options.limit} onChange={e=>change("limit")(+e.target.value)}>{[1,4,8,16,32,64].map(n=><option key={n} value={n}>{n} GB</option>)}</select></label>}
          {info.used>0 && <button className="chipbtn" onClick={async()=>{await phone.clearMashLibrary(); await inspect();}}>Clear saved originals · {size(info.used)}</button>}
          {info.space.length>1 && <label>Temporary storage<select className="input" value={options.volume} onChange={e=>change("volume")(+e.target.value)}>{info.space.map((s,i)=><option key={i} value={i}>{i ? "Removable drive "+i : "Internal"} · {size(s)}</option>)}</select></label>}
          <button className="btn outline sm" onClick={async()=>{try {const folder=await phone.chooseQueueFolder();if(folder?.tree) set(o=>({...o,tree:folder.tree,label:folder.label}));}catch{warn("Choose a writable folder or use Movies.");}}}>Save to {options.label || "Movies / Glimpse"} · Change</button>
          {options.tree && <button className="chipbtn" onClick={()=>set(o=>({...o,tree:"",label:""}))}>Use Movies / Glimpse</button>}
          {options.keep && job.cuts.every(c=>c.own) && <button className="btn outline sm" disabled={info.used+info.retain>options.limit*1073741824 || info.bytes>info.space[options.volume]} onClick={()=>start(true)}>Save selection offline without rendering</button>}
          {blocked && <span role="alert">{blocked}</span>}
          <button className="btn" disabled={!!blocked} onClick={()=>start()}>{info.bytes ? "Download & render" : "Render now"}</button>
        </>}
        {error && <span role="alert">{error}</span>}
        <button className="btn outline" onClick={()=>show(false)}>Back to selection</button>
      </div>}
    </Sheet>
  </div>;
}
