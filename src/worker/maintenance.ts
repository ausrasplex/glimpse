import { DelayedError, type Job } from "bullmq";
import { counts, itemAt, stopKey, type Batch } from "../server/maintenance";
import { redis } from "../server/queue";
import { processMedia } from "./media";

// Yield after every item. Normal uploads take precedence when this job returns to the queue.
export async function maintain(job: Job<Batch>, token?: string) {
  const { run, mode, total } = job.data;
  const progress = counts(job.progress);
  const index = progress.updated + progress.skipped + progress.failed;
  if (index >= total) return "finished";
  if (await redis().exists(stopKey(run))) return "cancelled";
  const mediaId = await itemAt(run, index);
  try {
    const result = await processMedia(mediaId, mode);
    if (result === "skipped") progress.skipped++;
    else progress.updated++;
  } catch (error) {
    console.error("[maintenance]", run, mediaId, error);
    progress.failed++;
  }
  await job.updateProgress(progress);
  if (index + 1 === total) return "finished";
  if (await redis().exists(stopKey(run))) return "cancelled";
  await job.moveToDelayed(Date.now() + 100, token);
  throw new DelayedError();
}
