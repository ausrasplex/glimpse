package app.glimpse.mobile;

// Use integer tenths throughout to match Glimpse's saved trim precision.
final class TrimRange {
    final int duration, limit;
    int start, length;

    TrimRange(long durationMs, int maximum, int initialStart, int initialLength) {
        duration = (int) Math.min(Integer.MAX_VALUE, durationMs / 100);
        if (duration < 5) throw new IllegalArgumentException("Video too short");
        limit = Math.min(duration, Math.max(5, maximum));
        start = initialStart < 0 ? Math.round(duration * .2f) : initialStart;
        resize(initialLength);
    }

    void resize(int value) {
        length = Math.max(5, Math.min(limit, value));
        move(start);
    }

    void move(int value) { start = Math.max(0, Math.min(duration - length, value)); }
    int end() { return start + length; }
    long startMs() { return start * 100L; }
    long endMs() { return end() * 100L; }
}
