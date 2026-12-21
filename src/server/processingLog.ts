import { and, eq, lt } from "drizzle-orm";
import { db, schema } from "./db";
import { id } from "./ids";
import { getSettings } from "./settings";

const logs = schema.processingLogs;
export type Outcome = "success" | "failed" | "skipped" | "cancelled";
type Details = Record<string, string | number>;

// Never persist raw exceptions. Encoder and storage errors can contain paths, URLs or credentials.
export function diagnosis(error: unknown) {
  const msg = String(error);
  if (/ENOSPC|no space left/i.test(msg)) return "Storage is full. Free space and retry.";
  if (/ENOENT|not found|no such file/i.test(msg)) return "Source unavailable. Check storage and the original file.";
  if (/timeout|timed out/i.test(msg)) return "Operation timed out. Check worker load and storage.";
  if (/invalid data|unsupported|codec/i.test(msg)) return "Invalid or unsupported media. Check the original.";
  if (/ffmpeg|ffprobe/i.test(msg)) return "Media conversion failed. Check the worker log for this time.";
  return "Operation failed. Check the server log for this time.";
}

export function activity(item: string, kind: string, start = Date.now()) {
  const key = kind === "upload" ? "upload-" + item : id("log_");
  const row = { id: key, item, activity: kind, startedAt: new Date(start) };
  const details: Details = {};
  const warn = () => console.warn("[logs] Unable to save activity");
  return {
    details,
    async begin() {
      await db.insert(logs).values({ ...row, status: "running", details: { ...details } })
        .onConflictDoNothing().catch(warn);
    },
    async finish(status: Outcome, extra: Details = {}) {
      const values = { status, finishedAt: new Date(), details: { ...details, ...extra } };
      await db.insert(logs).values({ ...row, ...values })
        .onConflictDoUpdate({ target: logs.id, set: values }).catch(warn);
    }
  };
}

export async function pruneLogs(days?: number) {
  const now = Date.now();
  const keep = days ?? (await getSettings()).logDays;
  await db.delete(logs).where(lt(logs.startedAt, new Date(now - keep * 86400000)));
  await db.update(logs).set({ status: "interrupted" }).where(and(
    eq(logs.status, "running"), lt(logs.startedAt, new Date(now - 86400000))));
}
