// Full-screen viewer only. Rewind the hidden decoder while its partner plays.
// The editor needs live scrubbing and continues to use ClipView.
export function clipLoop(first: HTMLVideoElement, second: HTMLVideoElement, start: number, end: number) {
  let front = first, back = second;
  let running = false, disposed = false, single = false;
  let frame = 0;
  const videos = [first, second];
  const show = () => {
    front.style.opacity = "1";
    back.style.opacity = "0";
  };
  function cue(v: HTMLVideoElement) {
    v.pause();
    v.currentTime = start;
  }
  function play() {
    const v = front;
    v.play().catch(error => {
      if (!running || disposed || front !== v || error.name === "AbortError") return;
      if (single || !back.src) return;
      // A second decoder may be unavailable. Return to the working player.
      single = true;
      v.pause();
      [front, back] = [back, front];
      show();
      cue(front);
      play();
    });
  }
  function prepare(this: HTMLVideoElement) {
    if (disposed || this !== front || single || back.src) return;
    // Give the first frame priority over the second range request.
    back.src = front.src;
    cue(back);
  }
  function check() {
    if (!running || disposed || front.seeking) return;
    if (!front.ended && (front.paused || front.currentTime < end)) return;
    if (!single && !back.error && !back.seeking && back.readyState >= 2 &&
        Math.abs(back.currentTime - start) < 0.05) {
      front.pause();
      [front, back] = [back, front];
      show();
      play();
      cue(back);
    } else {
      // Slow connections and devices with one decoder can still loop.
      cue(front);
      play();
    }
  }
  function tick() {
    check();
    if (running) frame = requestAnimationFrame(tick);
  }
  show();
  if (start) first.currentTime = start;
  for (const v of videos) {
    v.addEventListener("playing", prepare);
    v.addEventListener("ended", check);
    v.addEventListener("timeupdate", check);
  }
  return {
    setPlaying(value: boolean) {
      if (disposed || value === running) return;
      running = value;
      if (running) {
        if (front.ended || front.currentTime >= end) cue(front);
        play();
        frame = requestAnimationFrame(tick);
      } else {
        cancelAnimationFrame(frame);
        front.pause();
      }
    },
    dispose() {
      disposed = true;
      running = false;
      cancelAnimationFrame(frame);
      for (const v of videos) {
        v.removeEventListener("playing", prepare);
        v.removeEventListener("ended", check);
        v.removeEventListener("timeupdate", check);
        v.pause();
      }
      second.removeAttribute("src");
      second.load();
    }
  };
}
