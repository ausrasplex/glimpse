import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "../icons.jsx";
import { Opts } from "../ui.jsx";
import { fmtSec } from "../util.js";
import { haptic, phone } from "../platform.js";
import { timeline, visibleTiles } from "../timeline";

// Fill in the visible part of long phone videos after scrolling settles.
// Keep the existing overview frames while waiting, and never seek the player.
function useDetails(url, tiles, duration, shown) {
  const [detail, setDetail] = useState(null);
  const cache = useRef(new Map());
  const uri = phone?.frames && url?.match(/^\/_glimpse_media_\/\?uri=(.+)$/)?.[1];
  const times = tiles.map(tile => +tile.center.toFixed(3));
  const signature = times.join(",");
  useEffect(() => {
    cache.current = new Map();
    setDetail(null);
  }, [uri]);
  useEffect(() => {
    if (!uri || !shown || duration <= 20) return;
    let cancelled = false;
    const frames = cache.current;
    const timer = setTimeout(async () => {
      const missing = times.filter(t => !frames.has(t));
      try {
        for (let i = 0; i < missing.length && !cancelled; i += 4) {
          const batch = missing.slice(i, i + 4);
          const result = await phone.frames(decodeURIComponent(uri), batch, 80);
          if (cancelled) return;
          result.forEach((img, j) => {
            if (img) frames.set(batch[j], "url(" + img + ") center/cover");
          });
          while (frames.size > 100) frames.delete(frames.keys().next().value);
          setDetail({ uri, frames: new Map(frames) });
        }
      } catch { /* Keep the overview if the phone cannot extract more frames. */ }
    }, 350);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [uri, shown, duration, signature]);
  return detail && detail.uri === uri ? detail.frames : null;
}

export function TrimStrip({ frames, grad, dur, start, len, maxLen, onChange, headRef, onScrub, url, shown }) {
  const rail = useRef(null);
  const drag = useRef(null);
  const settle = useRef(null);
  const [width, setWidth] = useState(240);
  const [custom, setCustom] = useState(null);
  const track = timeline(width, dur, len);
  const tiles = visibleTiles(width, track.scale, start, dur);
  const detail = useDetails(url, tiles, dur, shown);
  const max = Math.min(maxLen, dur);
  const lastScroll = useRef(null);
  useLayoutEffect(() => {
    const node = rail.current;
    const measure = () => { if (node.clientWidth) setWidth(node.clientWidth); };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);
  // Do not write rounded positions back into a moving native scroll view.
  useLayoutEffect(() => {
    const node = rail.current;
    if (lastScroll.current !== start) node.scrollLeft = track.position(start);
    lastScroll.current = null;
    if (headRef.current) headRef.current.style.left = "0%";
  }, [start, len, width, dur]);
  useEffect(() => () => { clearTimeout(settle.current); onScrub(false); }, [onScrub]);

  function move(t) {
    const next = track.bound(t);
    rail.current.scrollLeft = track.position(next);
    if (next !== start) onChange({ start: next });
  }
  function scroll(e) {
    // A wider viewport can clamp the previous scroll offset before resize runs.
    if (e.currentTarget.clientWidth !== width) return;
    const x = e.currentTarget.scrollLeft;
    if (Math.abs(x - track.position(start)) < 0.51) return;
    const next = track.time(x);
    if (next === start) return;
    lastScroll.current = next;
    onScrub(true);
    clearTimeout(settle.current);
    settle.current = setTimeout(() => onScrub(false), 160);
    onChange({ start: next });
  }
  function length(value) {
    if (!Number.isFinite(value)) return;
    const next = Math.min(max, Math.max(0.5, +value.toFixed(1)));
    onChange({ len: next, start: Math.min(start, +Math.max(0, dur - next).toFixed(1)) });
  }
  function key(e) {
    const step = e.shiftKey ? 1 : 0.1;
    const keys = { ArrowLeft: start - step, ArrowRight: start + step, Home: 0, End: track.last, PageUp: start + 5, PageDown: start - 5 };
    if (!(e.key in keys)) return;
    e.preventDefault();
    move(keys[e.key]);
  }
  const arrow = dir => (
    <button className="film-nudge" disabled={dir < 0 ? start <= 0 : start >= track.last}
      aria-label={dir < 0 ? "Move 0.1 seconds earlier" : "Move 0.1 seconds later"}
      onClick={() => { haptic("tap"); move(start + dir / 10); }}>
      <Icon name={dir < 0 ? "chevL" : "chevR"} size={22} />
    </button>
  );
  return (
    <div className="film-editor">
      <div className="hrow between num film-times">
        {arrow(-1)}
        <span className="stack">
          <span>{fmtSec(start)} <span className="muted">–</span> {fmtSec(+(start + len).toFixed(1))}</span>
          <span className="small muted">{fmtSec(dur)} total</span>
        </span>
        {arrow(1)}
          <label className="num film-duration"><input aria-label="Clip length in seconds" inputMode="decimal" value={custom ?? len.toFixed(1)}
            onFocus={e => e.target.select()} onChange={e => setCustom(e.target.value)}
            onKeyDown={e => { if (e.key === "Enter") e.currentTarget.blur(); }}
            onBlur={() => { if (custom?.trim()) length(Number(custom.replace(",", "."))); setCustom(null); }} />s</label>
      </div>
      <div className="film-row">
        <button className="film-arrow" aria-label="Shorten clip by 0.1 seconds" disabled={len <= 0.5}
          onClick={() => { haptic("tap"); length(len - 0.1); }}>−</button>
        <div className="film-viewport">
          <div ref={rail} className="film-rail" role="slider" tabIndex={0} aria-label="Clip start"
            aria-valuemin={0} aria-valuemax={track.last} aria-valuenow={start} aria-valuetext={fmtSec(start)}
            onKeyDown={key} onScroll={scroll}
            onPointerDown={e => {
              if (e.pointerType !== "mouse" || e.button !== 0) return;
              e.currentTarget.setPointerCapture(e.pointerId);
              drag.current = { x: e.clientX, left: e.currentTarget.scrollLeft };
            }}
            onPointerMove={e => { if (drag.current) e.currentTarget.scrollLeft = drag.current.left + drag.current.x - e.clientX; }}
            onLostPointerCapture={() => { drag.current = null; }}>
            <div className="film-track" style={{ width: width + track.limit }}>
              {tiles.map(tile => {
                const index = Math.min(19, Math.floor(tile.center / dur * 20));
                const image = detail?.get(+tile.center.toFixed(3)) || frames[index] || grad;
                return <div key={tile.at} className="film-tile" style={{ left: track.pad + tile.left, width: tile.width + 0.25, background: image }} />;
              })}
            </div>
          </div>
          <div className="film-selection" style={{ width: track.windowWidth }} aria-hidden="true">
            <span ref={headRef} />
          </div>
        </div>
        <button className="film-arrow" aria-label="Lengthen clip by 0.1 seconds" disabled={len >= max}
          onClick={() => { haptic("tap"); length(len + 0.1); }}>+</button>
      </div>
      <div className="stack gap8" style={{ marginTop: 6 }}>
        <div className="hrow between gap8" style={{ alignItems: "baseline" }}>
          <span className="sec">Quick length</span>
          <span className="small faint">Keeps your start, moves the end</span>
        </div>
        <Opts value={+len.toFixed(1)} onChange={length} options={[1, 1.5, 2, 2.5].map(l => ({ id: l, label: l + "s", disabled: l > max }))} />
      </div>
      <span className="small faint" style={{ lineHeight: 1.4 }}>Swipe to move · − and + adjust length by 0.1s</span>
    </div>
  );
}
