export const activities = {
  upload: "Upload", video: "Video processing", photo: "Photo processing", mash: "Mash render",
  hdr: "HDR reprocessing", videos: "Video rebuild", thumbnails: "Thumbnails", retry: "Maintenance retry"
};
export const states = ["running", "success", "failed", "skipped", "cancelled", "interrupted"];
export const fields = {
  bytes: "Size (bytes)", duration: "Duration (s)", width: "Width", height: "Height", codec: "Codec",
  pixelFormat: "Pixel format", transfer: "Colour transfer", encoder: "Encoder", sessionMs: "Upload session", finaliseMs: "Finalise",
  uploadMs: "Upload session", elapsedMs: "Upload to completion", queueMs: "Queue wait", inputMs: "Read input", probeMs: "Inspect media", encodeMs: "Encode",
  previewsMs: "Poster and filmstrip", sourcesMs: "Prepare sources", segmentsMs: "Render segments",
  finishMs: "Join and mix", storeMs: "Save output", segments: "Segments", cacheHits: "Cache hits",
  savedMs: "Estimated render work avoided", totalMs: "Processing time", error: "Diagnosis"
};

type Row = { startedAt: string; finishedAt: string | null; activity: string; status: string; name?: string; owner?: string; details: Record<string, unknown> };
export function logCsv(rows: Row[]) {
  const cell = (v: unknown) => {
    const s = String(v ?? "").replace(/[\r\n\t]/g, " ");
    return '"' + (/^\s*[=+@-]/.test(s) ? "'" : "") + s.replace(/"/g, '""') + '"';
  };
  const columns = Object.keys(fields);
  return [["startUTC", "endUTC", "activity", "status", "name", "owner", ...columns],
    ...rows.map(r => [new Date(r.startedAt).toISOString(), r.finishedAt ? new Date(r.finishedAt).toISOString() : "",
      r.activity, r.status, r.name, r.owner, ...columns.map(k => r.details[k])])]
    .map(row => row.map(cell).join(",")).join("\r\n");
}
