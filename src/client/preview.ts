// Only trim previews use this watchdog. The phone can read duration and thumbnails even
// when WebView never presents a video frame. Ignore time spent paused or in the background.
export function watchPreview(video: HTMLVideoElement, failed: () => void, timeout = 6500) {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout>;
  let frame: number | undefined;
  function stop() {
    stopped = true;
    clearTimeout(timer);
    if (frame != null) video.cancelVideoFrameCallback(frame);
    video.removeEventListener("error", fail);
    video.removeEventListener("timeupdate", progress);
    document.removeEventListener("visibilitychange", reset);
  }
  function fail() {
    if (stopped) return;
    stop();
    failed();
  }
  function reset() {
    clearTimeout(timer);
    if (!stopped && !document.hidden) timer = setTimeout(fail, timeout);
  }
  function progress() {
    if (!video.paused && !video.seeking && video.readyState >= 2) reset();
  }
  function presented() {
    if (stopped) return;
    reset();
    frame = video.requestVideoFrameCallback(presented);
  }
  video.addEventListener("error", fail);
  document.addEventListener("visibilitychange", reset);
  if (typeof video.requestVideoFrameCallback === "function") frame = video.requestVideoFrameCallback(presented);
  else video.addEventListener("timeupdate", progress);
  reset();
  if (video.error) fail();
  return stop;
}
