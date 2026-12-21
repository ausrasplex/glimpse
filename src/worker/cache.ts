import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { env } from "../server/env";
import { probe, type Probe } from "./ff";
import { bounded } from "./performance";

// Only reuse immutable local inputs. A replaced file gets a new identity even at the same path.
async function identity(file: string) {
  const s = await stat(file, { bigint: true });
  return [file, s.dev, s.ino, s.size, s.mtimeNs, s.ctimeNs].join(":");
}

const probes = new Map<string, Probe>();
export async function probeOriginal(file: string, inspect = probe): Promise<Probe> {
  if (env.storage !== "local") return inspect(file);
  const key = await identity(file);
  const old = probes.get(key);
  if (old) return old;
  const result = await inspect(file);
  if (probes.size >= 2048) probes.delete(probes.keys().next().value!);
  probes.set(key, result);
  return result;
}

// Key the actual FFmpeg arguments and final text pixels. This covers trims, mute, fonts,
// timestamps, orientation, tone mapping, encoder and quality without retaining notes in keys.
export async function segmentKey(file: string, overlay: string | null, out: string, args: string[]) {
  const hash = createHash("sha256");
  hash.update(await identity(file));
  hash.update(JSON.stringify(args.map(a => a === out ? "<out>" : a === overlay ? "<overlay>" : a)));
  if (overlay) hash.update(await readFile(overlay));
  return hash.digest("hex");
}

// Worker-local, opt-in SSD cache. Never expose cached files as media. Copies are independent
// of segment scratch files, which can be overwritten during CPU fallback.
export class SegmentCache {
  private entries = new Map<string, { file: string; size: number; until: number; renderMs: number }>();
  private used = 0;
  private pending = Promise.resolve();
  private directory?: string;
  constructor(readonly limit: number, private root: string) {}

  private async remove(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return;
    await rm(entry.file, { force: true });
    this.entries.delete(key);
    this.used -= entry.size;
  }

  async restore(key: string, out: string, onHit?: (ms: number) => void) {
    const entry = this.entries.get(key);
    if (!entry || entry.until <= Date.now()) return false;
    this.entries.delete(key);
    this.entries.set(key, entry);
    try {
      await copyFile(entry.file, out, constants.COPYFILE_FICLONE);
      onHit?.(entry.renderMs);
      return true;
    } catch { return false; }
  }

  // Serialise cache mutations, not rendering. An unavailable cache never fails a mash.
  save(key: string, from: string, renderMs = 0) {
    this.pending = this.pending.then(async () => {
      const size = (await stat(from)).size;
      if (!size || size > this.limit) return;
      if (!this.directory) {
        await mkdir(this.root, { recursive: true });
        this.directory = await mkdtemp(join(this.root, "segments-"));
      } else await mkdir(this.directory, { recursive: true, mode: 0o700 });
      await this.remove(key);
      while (this.used + size > this.limit) await this.remove(this.entries.keys().next().value!);
      const file = join(this.directory, key);
      try { await copyFile(from, file, constants.COPYFILE_FICLONE); }
      catch (e) { await rm(file, { force: true }); throw e; }
      this.entries.set(key, { file, size, renderMs, until: Date.now() + 3600e3 });
      this.used += size;
    }).catch(e => console.warn("[cache] skipping segment:", (e as Error).message));
    return this.pending;
  }

  expire() {
    this.pending = this.pending.then(async () => {
      for (const [key, e] of this.entries) if (e.until <= Date.now()) await this.remove(key);
    }).catch(e => console.warn("[cache] cleanup:", (e as Error).message));
    return this.pending;
  }
}

export const segments = new SegmentCache(
  bounded(process.env.GLIMPSE_RENDER_CACHE_GB, 0, 0, 100) * 1024 ** 3, join(env.dataDir, "tmp")
);
