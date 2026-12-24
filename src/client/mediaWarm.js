import { useEffect } from "react";
import { app } from "./platform.js";

// Use WebView's private HTTP cache. Never prefetch originals or persist signed URLs.
export function useWarmPosters(urls) {
  const key = JSON.stringify(urls);
  useEffect(() => {
    if (!app?.media?.onWifi || !urls.length) return;
    let stopped = false;
    const pending = [...new Set(urls.filter(Boolean))];
    async function next() {
      if (!pending.length || document.hidden || stopped || !(await app.media.onWifi().catch(()=>false)) || stopped) return;
      const image = new Image();
      image.fetchPriority = "low";
      image.onload = image.onerror = next;
      image.src = pending.shift();
    }
    const timer=setTimeout(()=>{ next(); next(); },700);
    return () => { stopped=true; clearTimeout(timer); };
  },[key]);
}

export function useWarmNeighbours(previous,next) {
  useEffect(() => {
    if (!app?.media?.onWifi) return;
    let stopped=false;
    const players=[];
    const timer=setTimeout(async()=>{
      if (document.hidden || !(await app.media.onWifi().catch(()=>false)) || stopped) return;
      for(const src of new Set([next,previous].filter(Boolean))){
        const v=document.createElement("video");
        v.muted=true;
        v.preload="metadata";
        v.src=src;
        players.push(v);
      }
    },800);
    return ()=>{
      stopped=true;
      clearTimeout(timer);
      for (const v of players) { v.removeAttribute("src"); v.load(); }
    };
  },[previous,next]);
}
