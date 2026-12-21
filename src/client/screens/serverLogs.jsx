import React, { useEffect, useState } from "react";
import { useApp } from "../store.jsx";
import { Confirm } from "../ui.jsx";
import { app, copyText } from "../platform.js";
import { activities, fields, logCsv, states } from "../../shared/logs";

const time = value => value == null ? "—" : value < 1000 ? value + " ms" : (value / 1000).toFixed(2) + " s";
const local = date => new Date(date).toLocaleString();
const midnight = (day, next = 0) => {
  const d = day ? new Date(day + "T00:00:00") : new Date();
  d.setHours(0, 0, 0, 0);
  return d.setDate(d.getDate() + next);
};
function query(f) {
  return { ...f, today: midnight(), from: f.from && midnight(f.from), to: f.to && midnight(f.to, 1) };
}
const panel = { padding: 12, borderRadius: 12, background: "var(--raised)", minWidth: 0, overflowWrap: "anywhere" };
function Event({ row, retry, busy }) {
  const d = row.details;
  const elapsed = row.finishedAt ? Math.max(0, Date.parse(row.finishedAt) - Date.parse(row.startedAt)) : null;
  return <details style={panel}>
    <summary style={{ cursor: "pointer", fontSize: 14 }}>
      <strong>{activities[row.activity] || row.activity}</strong> · {time(d.totalMs ?? elapsed)}
      <div className="hrow between gap6" style={{ marginTop: 6 }}>
        <span className="small muted">{local(row.startedAt)}</span>
        <b className="small" style={{ color: row.status === "failed" ? "var(--danger)" : "var(--accent)" }}>{row.status}</b>
      </div>
      {row.name && <div className="small" style={{ marginTop: 6 }}>{row.name}</div>}
    </summary>
    <div className="stack gap6 small" style={{ marginTop: 12 }}>
      {row.owner && <span>Owner · {row.owner}</span>}
      {row.status === "running" && <span>Elapsed · {time(Math.max(0, Date.now() - Date.parse(row.startedAt)))}</span>}
      {row.finishedAt && <span>Finished · {local(row.finishedAt)}</span>}
      {(d.sessionMs || d.uploadMs) > 0 && d.bytes > 0 && <span>Upload · {(d.bytes * 0.008 / (d.sessionMs || d.uploadMs)).toFixed(1)} Mbps</span>}
      {Object.entries(fields).map(([k, label]) => d[k] == null ? null :
        <div key={k} className="hrow between gap12"><span className="muted">{label}</span>
          <span style={{ textAlign: "right" }}>{k.endsWith("Ms") ? time(d[k]) : k === "transfer" ?
            ({"arib-std-b67":"HLG", smpte2084:"PQ"}[d[k]] || d[k]) : typeof d[k] === "number" ? d[k].toLocaleString() : d[k]}</span>
        </div>)}
      {row.retry && <button disabled={busy} className="btn sm ghost" onClick={() => retry(row.id)}>Retry processing</button>}
    </div>
  </details>;
}

export default function ServerLogs({ users }) {
  const { act, toast, db } = useApp();
  const [filters, set] = useState({ page: 0 });
  const [result, show] = useState(null);
  const [error, setError] = useState("");
  const [days, confirmDays] = useState(null);
  const [busy, working] = useState(false);
  const [revision, refresh] = useState(0);
  const names = db.server.privacy === "private";
  useEffect(() => {
    let disposed = false, timer;
    show(null);
    setError("");
    async function load() {
      try {
        const data = await act("adminLogs", query(filters), { noRefresh: true, quiet: true });
        if (!disposed) { show(data); setError(""); }
      } catch (e) {
        if (!disposed) { show(null); setError(e.message || "Could not load logs."); }
      }
      if (!disposed && !filters.page) timer = setTimeout(load, 5000);
    }
    timer = setTimeout(load, 220);
    return () => { disposed = true; clearTimeout(timer); };
  }, [act, filters, names, revision]);
  const change = key => ({ target }) => set({ ...filters, page: 0, [key]: target.value });
  async function run(fn) {
    working(true);
    try { await fn(); } catch (e) { toast(e.message, null, "warn"); }
    finally { working(false); }
  }
  const action = (type, args, msg) => run(async () => {
    await act(type, args, { quiet: true });
    toast(msg);
    refresh(n => n + 1);
  });
  const exportCsv = () => run(async () => {
    const data = await act("adminLogs", { ...query(filters), page: 0, export: true }, { noRefresh: true, quiet: true });
    const csv = logCsv(data.rows);
    if (app) { toast(await copyText(csv) ? "CSV copied" : "Couldn't copy CSV"); return; }
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    link.download = "glimpse-logs.csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 10000);
  });
  const s = result?.summary;
  const stats = s && [
    ["Processed today", s.today], ["Success / failed", s.success + " / " + s.failed],
    ["Avg. upload", s.mbps == null ? "—" : s.mbps + " Mbps"], ["Avg. processing", time(s.ms)],
    ["CPU / GPU", s.cpu + " / " + s.gpu], ["Cache hit rate", +s.segments ? Math.round(100 * s.hits / s.segments) + "%" : "—"]
  ];
  return <>
    <div className="stack gap8">
      <div className="hrow between gap8"><strong>Activity</strong><span className="small muted">{filters.page ? "Paused" : "Refreshes every 5s"}</span></div>
      <div className="grid2">
        <select className="input" aria-label="Activity" value={filters.kind || ""} onChange={change("kind")}>
          <option value="">All activities</option>{Object.entries(activities).map(([k,v]) => <option key={k} value={k}>{v}</option>)}
        </select>
        <select className="input" aria-label="Status" value={filters.status || ""} onChange={change("status")}>
          <option value="">All statuses</option>{states.map(k => <option key={k}>{k}</option>)}
        </select>
        {["from","to"].map(k => <label key={k} className="small muted" style={{ minWidth: 0 }}>{k === "from" ? "From" : "Through"}
          <input className="input" style={{ minWidth: 0, width: "100%" }} type="date" value={filters[k] || ""} onChange={change(k)} />
        </label>)}
      </div>
      {names ? <>
        <input type="search" className="input" aria-label="Search filenames or titles" placeholder="Filename or mash title" value={filters.search || ""} onChange={change("search")} />
        <select className="input" aria-label="Owner" value={filters.owner || ""} onChange={change("owner")}>
          <option value="">All owners</option>{users.map(u => <option key={u.id} value={u.id}>{u.name}</option>)}
        </select>
      </> : <span className="small muted">Shared server · filenames and owners are hidden.</span>}
      <div className="hrow between gap6">
        <button className="chipbtn" onClick={() => set({ page: 0 })}>Reset filters</button>
        <button className="chipbtn" disabled={!s?.total || busy} onClick={exportCsv}>{app ? "Copy CSV" : "Export CSV"}</button>
      </div>
      {s?.total > 2000 && <span className="small muted">CSV includes the latest 2,000 matches. Narrow the dates for older entries.</span>}
    </div>
    {error ? <span role="alert">{error}</span> : !s ? <span className="small muted">Loading activity…</span> : <>
      <div className="grid2">{stats.map(([key,value]) => <div key={key} className="stack gap2" style={panel}>
        <span className="small muted">{key}</span><strong>{value}</strong>
      </div>)}</div>
      <span className="small muted">Filtered totals · local time · upload speed includes pauses and retries.</span>
      {+s.saved > 0 && <span className="small">Estimated render work avoided · {time(s.saved)}</span>}
      <div className="stack gap8">
        {!result.rows.length && <span className="small muted">No matching activity. History starts when logging is installed.</span>}
        {result.rows.map(row => <Event key={row.id} row={row} busy={busy} retry={id => action("adminRetryLog", { id }, "Retry queued")} />)}
      </div>
      <div className="hrow between gap6">
        <button className="chipbtn" disabled={!filters.page} onClick={() => set({ ...filters, page: filters.page - 1 })}>Newer</button>
        <span className="small muted">{s.total} events</span>
        <button className="chipbtn" disabled={(filters.page + 1) * 30 >= s.total} onClick={() => set({ ...filters, page: filters.page + 1 })}>Older</button>
      </div>
      <label className="hrow between gap8 small">Keep logs for
        <select className="input" style={{ width: "auto" }} disabled={busy} value={result.days} onChange={e => confirmDays(+e.target.value)}>
          {[7,30,90].map(n => <option key={n} value={n}>{n} days</option>)}
        </select>
      </label>
    </>}
    <Confirm open={!!days} title="Change log retention?" body={"Keep " + days + " days of history. Older log entries will be deleted immediately. Media files are unaffected."}
      danger={days < result?.days} confirm="Apply" onClose={() => confirmDays(null)}
      onConfirm={() => { confirmDays(null); action("adminLogRetention", { days }, "Log retention updated"); }} />
  </>;
}
