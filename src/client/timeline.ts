// The server stores trim points in tenths. Padding puts both the first and last
// possible selections under the fixed window without extending past the video.
export function timeline(width: number, duration: number, length: number) {
  const span = Math.min(duration, length);
  const windowWidth = Math.min(Math.max(42, span * 52), width * 0.56);
  const scale = windowWidth / span;
  const pad = (width - windowWidth) / 2;
  const last = Math.max(0, +(duration - span).toFixed(1));
  const limit = Math.round(last * scale);
  const bound = (t: number) => Math.max(0, Math.min(last, +t.toFixed(1)));
  const position = (time: number) => last ? Math.round(bound(time) * limit / last) : 0;
  const time = (x: number) => limit ? bound(x * last / limit) : 0;
  return { scale, windowWidth, pad, last, limit, bound, position, time };
}

// Keep a few extra tiles on each side for fast flings. Work is bounded by
// viewport size even for hour-long videos.
export function visibleTiles(width: number, scale: number, start: number, duration: number) {
  const seconds = Math.max(0.5, Math.round(42 / scale * 2) / 2);
  const first = Math.max(0, Math.floor((start - 2 * width / scale) / seconds));
  const end = Math.min(Math.ceil(duration / seconds), Math.ceil((start + 3 * width / scale) / seconds));
  return Array.from({ length: end - first }, (_, i) => {
    const at = (i + first) * seconds;
    const span = Math.min(seconds, duration - at);
    return { at, center: at + span / 2, left: at * scale, width: span * scale };
  });
}
