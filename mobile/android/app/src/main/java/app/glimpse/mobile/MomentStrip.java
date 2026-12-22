package app.glimpse.mobile;

import android.content.Context;
import android.graphics.*;
import android.media.MediaMetadataRetriever;
import android.net.Uri;
import android.os.Build;
import android.util.LruCache;
import android.view.*;
import android.widget.OverScroller;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;

// One decoder, one outstanding request. After each decode choose the closest
// missing visible tile again, so flinging never queues an entire movie.
final class MomentStrip extends View {
    interface Listener { void scrub(int start, boolean dragging); }
    private final TrimRange range;
    private final Listener listener;
    private final Uri uri;
    private final Paint paint = new Paint(Paint.FILTER_BITMAP_FLAG);
    private final ExecutorService worker = Executors.newSingleThreadExecutor();
    private final LruCache<Integer, Bitmap> images = new LruCache<>(48);
    private final GestureDetector gesture;
    private final OverScroller scroll;
    private final float density;
    private MediaMetadataRetriever reader;
    private boolean loading, closed, failed, dragging, flinging;
    private float offset;
    private long position;

    MomentStrip(Context context, Uri source, TrimRange selection, Listener callback) {
        super(context);
        range = selection;
        listener = callback;
        uri = source;
        density = getResources().getDisplayMetrics().density;
        scroll = new OverScroller(context);
        setContentDescription("Swipe to select a moment");
        gesture = new GestureDetector(context, new GestureDetector.SimpleOnGestureListener() {
            @Override public boolean onDown(MotionEvent event) {
                scroll.forceFinished(true);
                flinging = false;
                offset = range.start;
                dragging = true;
                listener.scrub(range.start, true);
                return true;
            }
            @Override public boolean onScroll(MotionEvent a, MotionEvent b, float dx, float dy) {
                offset = Math.max(0, Math.min(range.duration - range.length, offset + dx / scale()));
                listener.scrub(Math.round(offset), true);
                return true;
            }
            @Override public boolean onFling(MotionEvent a, MotionEvent b, float vx, float vy) {
                flinging = true;
                scroll.fling(Math.round(range.start * scale()), 0, (int) -vx, 0,
                    0, Math.round((range.duration - range.length) * scale()), 0, 0);
                postInvalidateOnAnimation();
                return true;
            }
        });
        gesture.setIsLongpressEnabled(false);
    }

    private float scale() {
        return Math.min(getWidth() * .56f, Math.max(44 * density, 5.2f * density * range.length)) / range.length;
    }

    @Override public boolean onTouchEvent(MotionEvent event) {
        gesture.onTouchEvent(event);
        int action = event.getActionMasked();
        if (action == MotionEvent.ACTION_CANCEL || (action == MotionEvent.ACTION_UP && scroll.isFinished())) stop();
        return true;
    }

    void stop() {
        scroll.forceFinished(true);
        flinging = false;
        if (dragging) {
            dragging = false;
            listener.scrub(range.start, false);
        }
    }

    @Override public void computeScroll() {
        if (!flinging || scale() <= 0) return;
        if (scroll.computeScrollOffset()) {
            listener.scrub(Math.round(scroll.getCurrX() / scale()), true);
            postInvalidateOnAnimation();
        } else stop();
    }

    void clock(long ms) { position = ms; invalidate(); }

    @Override protected void onDraw(Canvas c) {
        float px = scale(), w = getWidth(), h = getHeight();
        if (px <= 0) return;
        float left = (w - range.length * px) / 2, right = w - left;
        int step = Math.max(1, Math.round(44 * density / px));
        int first = Math.max(0, (int) Math.floor((range.start - left / px) / step) * step);
        float distance = Float.MAX_VALUE;
        int request = -1;
        c.drawColor(0xff181716);
        for (int t = first; t < range.duration; t += step) {
            float x = left + (t - range.start) * px;
            if (x >= w) break;
            int span = Math.min(step, range.duration - t);
            float x2 = x + span * px;
            int key = t + span / 2;
            Bitmap bitmap = images.get(key);
            if (bitmap != null) {
                float factor = Math.max((x2 - x) / bitmap.getWidth(), h / bitmap.getHeight());
                float bw = bitmap.getWidth() * factor, bh = bitmap.getHeight() * factor;
                c.save();
                c.clipRect(x, 0, x2, h);
                paint.setColor(Color.WHITE);
                c.drawBitmap(bitmap, null, new RectF((x+x2-bw)/2, (h-bh)/2, (x+x2+bw)/2, (h+bh)/2), paint);
                c.restore();
            } else {
                paint.setColor(0xff383531);
                c.drawRect(x, 0, x2-1, h, paint);
                float d = Math.abs((x+x2-w)/2);
                if (d < distance) { request = key; distance = d; }
            }
        }
        if (request >= 0 && !loading && !closed && !failed) decode(request);
        paint.setColor(0x80000000);
        c.drawRect(0, 0, left, h, paint);
        c.drawRect(right, 0, w, h, paint);
        float x = left + (position / 100f - range.start) * px;
        paint.setColor(Color.WHITE);
        if (x >= left && x < right) c.drawRect(x, 0, x + density, h, paint);
        paint.setColor(0xffe8a33d);
        paint.setStyle(Paint.Style.STROKE);
        paint.setStrokeWidth(4 * density);
        c.drawRect(left, 2*density, right, h-2*density, paint);
        paint.setStyle(Paint.Style.FILL);
    }

    private void decode(int key) {
        loading = true;
        worker.execute(() -> {
            Bitmap small = null;
            try {
                if (reader == null) {
                    reader = new MediaMetadataRetriever();
                    reader.setDataSource(getContext(), uri);
                }
                long us = key * 100000L;
                if (Build.VERSION.SDK_INT >= 27) {
                    small = reader.getScaledFrameAtTime(us, MediaMetadataRetriever.OPTION_CLOSEST, 160, 240);
                    if (small == null) small = reader.getScaledFrameAtTime(us, MediaMetadataRetriever.OPTION_CLOSEST_SYNC, 160, 240);
                } else {
                    Bitmap raw = reader.getFrameAtTime(us, MediaMetadataRetriever.OPTION_CLOSEST_SYNC);
                    if (raw != null) {
                        float ratio = Math.min(160f / raw.getWidth(), 240f / raw.getHeight());
                        small = Bitmap.createScaledBitmap(raw, Math.max(1, Math.round(raw.getWidth()*ratio)),
                            Math.max(1, Math.round(raw.getHeight()*ratio)), true);
                        if (small != raw) raw.recycle();
                    }
                }
            } catch (RuntimeException ignored) { /* The player remains usable without thumbnails. */ }
            Bitmap result = small;
            post(() -> {
                if (closed) return;
                loading = false;
                if (result == null) failed = true;
                else images.put(key, result);
                invalidate();
            });
        });
    }

    void close() {
        closed = true;
        scroll.forceFinished(true);
        flinging = false;
        dragging = false;
        images.evictAll();
        worker.execute(() -> { if (reader != null) try { reader.release(); } catch (Exception ignored) {} });
        worker.shutdown();
    }
}
