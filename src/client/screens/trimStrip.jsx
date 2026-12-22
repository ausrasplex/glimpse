import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Opts } from "../ui.jsx";
import { fmtSec } from "../util.js";
import { haptic, phone } from "../platform.js";
import { timeline, visibleTiles, trimEdge } from "../timeline";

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
  const edgeDrag = useRef(null);
  const [sizing, setSizing] = useState(null);
  const track = timeline(width, dur, len);
  // Keep the opposite edge visually anchored until release. Zoom out when
  // necessary to accommodate an extended selection without losing the handle.
  if (sizing) {
    const room = Math.max(64, width - 64 - sizing.pad);
    track.windowWidth = Math.min(room, Math.max(64, sizing.scale * len));
    track.pad = sizing.edge === "end" ? sizing.pad : width - sizing.pad - track.windowWidth;
    track.scale = track.windowWidth / len;
    track.limit = Math.round(track.last * track.scale);
  }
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
    if (sizing) node.scrollLeft = Math.round(start * track.scale);
    else if (lastScroll.current !== start) node.scrollLeft = track.position(start);
    lastScroll.current = null;
    if (headRef.current) headRef.current.style.left = "0%";
  }, [start, len, width, dur, sizing]);
  useEffect(() => () => { clearTimeout(settle.current); clearInterval(edgeDrag.current?.timer); onScrub(false); }, [onScrub]);

  function move(t) {
    const next = track.bound(t);
    rail.current.scrollLeft = track.position(next);
    if (next !== start) onChange({ start: next });
  }
  function scroll(e) {
    // A wider viewport can clamp the previous scroll offset before resize runs.
    if (edgeDrag.current || sizing || e.currentTarget.clientWidth !== width) return;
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
  function adjust(edge, delta) {
    onChange(trimEdge(edge, start, len, delta, dur, max));
  }
  function dragBy(state, seconds) {
    state.delta += seconds;
    const next = trimEdge(state.edge, state.start, state.len, state.delta, dur, max);
    // Discard overshoot at a limit so reversing direction works immediately.
    const actual = state.edge === "start" ? next.start - state.start : next.len - state.len;
    if (Math.abs(state.delta - actual) > 0.051) state.delta = actual;
    if (state.lastLen === next.len) return;
    state.lastLen = next.len;
    onChange(next);
  }
  function begin(e, edge) {
    if (edgeDrag.current || e.button !== 0 || !e.isPrimary) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    const box = rail.current.getBoundingClientRect();
    clearTimeout(settle.current);
    lastScroll.current = null;
    const state = { edge, start, len, id: e.pointerId, x: e.clientX, delta: 0, lastLen: len, scale: track.scale, pad: track.pad };
    edgeDrag.current = state;
    setSizing(state);
    onScrub(true);
    // Continue expanding when the finger runs out of screen. A tap alone never resizes.
    state.timer = setInterval(() => {
      if (!state.moved) return;
      const outside = edge === "start" ? box.left + 68 - state.x : state.x - box.right + 68;
      if (outside < 0) return;
      dragBy(state, (edge === "start" ? -1 : 1) * Math.min(1, (8 + outside) / 80));
    }, 80);
  }
  function stretch(e) {
    const state = edgeDrag.current;
    if (!state || state.id !== e.pointerId) return;
    dragBy(state, (e.clientX - state.x) / state.scale);
    state.x = e.clientX;
    state.moved = true;
  }
  function finish(e) {
    if (edgeDrag.current?.id !== e.pointerId) return;
    clearInterval(edgeDrag.current.timer);
    edgeDrag.current = null;
    setSizing(null);
    onScrub(false);
  }
  const handle = edge => {
    const left = edge === "start";
    const value = left ? start : +(start + len).toFixed(1);
    const min = left ? Math.max(0, start + len - max) : start + Math.min(0.5, dur);
    const upper = left ? start + len - Math.min(0.5, dur) : Math.min(dur, start + max);
    return <div className={"trim-grip " + edge} role="slider" tabIndex={0}
      style={{ left: left ? track.pad : track.pad + track.windowWidth }}
      aria-label={left ? "Trim start" : "Trim end"} aria-valuemin={+min.toFixed(1)}
      aria-valuemax={+upper.toFixed(1)} aria-valuenow={value} aria-valuetext={fmtSec(value)}
      onPointerDown={e => begin(e, edge)} onPointerMove={stretch}
      onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
      onKeyDown={e => {
        const step = e.shiftKey ? 1 : 0.1;
        const keys = { ArrowLeft: -step, ArrowRight: step, Home: min - value, End: upper - value };
        if (!(e.key in keys)) return;
        e.preventDefault();
        adjust(edge, keys[e.key]);
      }} />;
  };
  return (
    <div className="film-editor">
      <div className="film-row">
        <button className="film-arrow" aria-label="Move 0.1 seconds earlier" disabled={start <= 0}
          onClick={() => { haptic("tap"); move(start - 0.1); }}>−</button>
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
          <div className="film-selection" style={{ width: track.windowWidth, left: track.pad, transform: "none" }} aria-hidden="true">
            <span ref={headRef} />
          </div>
          {handle("start")}
          {handle("end")}
        </div>
        <button className="film-arrow" aria-label="Move 0.1 seconds later" disabled={start >= track.last}
          onClick={() => { haptic("tap"); move(start + 0.1); }}>+</button>
      </div>
      <div className="stack gap8" style={{ marginTop: 6 }}>
        <div className="hrow between gap8" style={{ alignItems: "baseline" }}>
          <span className="sec">Quick length</span>
          <span className="small faint">Keeps your start, moves the end</span>
        </div>
        <Opts value={+len.toFixed(1)} onChange={length} options={[1, 1.5, 2, 2.5].map(l => ({ id: l, label: l + "s", disabled: l > max }))} />
      </div>
      <span className="small faint" style={{ lineHeight: 1.4 }}>Drag either gold handle to trim. Swipe to move or use − and + to jog by 0.1s.</span>
    </div>
  );
}
