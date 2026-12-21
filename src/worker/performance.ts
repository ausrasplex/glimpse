// Settings are per worker process. Keep the default CPU and disk load predictable on small servers.
export function bounded(value: string | undefined, fallback: number, min: number, max: number) {
  if (!value?.trim() || !Number.isInteger(Number(value))) return fallback;
  return Math.max(min, Math.min(max, Number(value)));
}
export const mediaSlots = bounded(process.env.GLIMPSE_MEDIA_JOBS, 2, 1, 4);
export const segmentSlots = bounded(process.env.GLIMPSE_SEGMENT_JOBS, 1, 1, 4);

// Never clean up a job directory or retry with a different encoder while a sibling is still writing.
export async function together<T>(jobs: Promise<T>[]) {
  const results = await Promise.allSettled(jobs);
  for (const result of results) if (result.status === "rejected") throw result.reason;
}

export function timer(kind: string) {
  const start = performance.now();
  let last = start;
  const timings: Record<string, number> = {};
  return {
    mark(stage: string) {
      const now = performance.now();
      timings[stage] = Math.round(now - last);
      last = now;
    },
    snapshot() { return { ...timings, totalMs: Math.round(performance.now() - start) }; },
    finish(info: Record<string, number | string | boolean> = {}) {
      if (process.env.GLIMPSE_TIMINGS === "true") {
        console.log("[timing]", JSON.stringify({ kind, ...info, ...timings, totalMs: Math.round(performance.now() - start) }));
      }
    }
  };
}
