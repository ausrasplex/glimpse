// Only a confirmed selection can skip the standard editor. Native time units are tenths.
export function nativeTrim(result: { cancelled?: boolean; standard?: boolean; start?: number; length?: number; duration?: number; muted?: boolean; clipOnly?: boolean; clipUri?: string; clipBytes?: number } | null, maximum: number) {
  if (!result || result.cancelled) return { action: "cancel" } as const;
  const { start = -1, length = -1, duration = -1 } = result;
  const exported = result.clipOnly || result.clipUri != null || result.clipBytes != null;
  if (![start, length, duration].every(Number.isSafeInteger) || start < 0 || length < 5 ||
      length > maximum || start + length > duration) return { action: exported ? "cancel" : "standard" } as const;
  if (exported) {
    // Fail closed. Never replace a failed clip export with the original recording.
    const { clipUri, clipBytes } = result;
    if (result.clipOnly !== true || result.standard || start !== 0 || duration !== length ||
        typeof clipUri !== "string" || !/^content:\/\/app\.glimpse\.mobile\.fileprovider\/my_cache_images\/moment-exports\/[a-f0-9-]{36}\.mp4$/.test(clipUri) ||
        typeof clipBytes !== "number" || !Number.isSafeInteger(clipBytes) || clipBytes < 1)
      return { action: "cancel" } as const;
    return {
      action: "confirm",
      file: { uri: clipUri, size: clipBytes, type: "video/mp4", name: "Glimpse-clip.mp4", duration: length / 10 },
      selection: { start: 0, len: length / 10, duration: length / 10, muted: !!result.muted, clipOnly: true }
    } as const;
  }
  return {
    action: result.standard ? "standard" : "confirm",
    selection: { start: start / 10, len: length / 10, duration: duration / 10, muted: !!result.muted }
  } as const;
}
