// Only a confirmed selection can skip the standard editor. Native time units are tenths.
export function nativeTrim(result: { cancelled?: boolean; standard?: boolean; start?: number; length?: number; duration?: number; muted?: boolean } | null, maximum: number) {
  if (!result || result.cancelled) return { action: "cancel" } as const;
  const { start = -1, length = -1, duration = -1 } = result;
  if (![start, length, duration].every(Number.isSafeInteger) || start < 0 || length < 5 ||
      length > maximum || start + length > duration) return { action: "standard" } as const;
  return {
    action: result.standard ? "standard" : "confirm",
    selection: { start: start / 10, len: length / 10, duration: duration / 10, muted: !!result.muted }
  } as const;
}
