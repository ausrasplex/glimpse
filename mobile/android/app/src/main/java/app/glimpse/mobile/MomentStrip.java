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
    private int edge;
    private float gripX, gripValue, gripScale, anchor;
    // The jog buttons sit over both ends of the strip.
    static final int ARROW = 44;
    private final Runnable extend = new Runnable() {
        @Override public void run() {
            if (closed || edge == 0) return;
            float outside = ARROW + 24 - (edge < 0 ? gripX : getWidth() - gripX) / density;
            if (outside < 0) return;
            gripValue += edge * Math.min(10, (8 + outside) / 8);
            changeEdge();
            postDelayed(this, 80);
        }
    };

    private void changeEdge() {
        int previous = range.length;
        range.trim(edge < 0, Math.round(gripValue));
        int value = edge < 0 ? range.start : range.end();
        if (Math.round(gripValue) != value) gripValue = value;
        if (previous != range.length) listener.scrub(range.start, true);
    }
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
        if (edge != 0) {
            float room = Math.max(64 * density, getWidth() - anchor - (ARROW + 20) * density);
            return Math.min(room, Math.max(64 * density, gripScale * range.length)) / range.length;
        }
        return Math.min(getWidth() * .56f, Math.max(64 * density, 5.2f * density * range.length)) / range.length;
    }

    @Override public boolean onTouchEvent(MotionEvent event) {
        int action = event.getActionMasked();
        if (action == MotionEvent.ACTION_DOWN && getWidth() > 0) {
            float x = event.getX();
            float pad = (getWidth() - range.length * scale()) / 2;
            if (Math.abs(x - (pad - 9 * density)) <= 18 * density ||
                Math.abs(x - (getWidth() - pad + 9 * density)) <= 18 * density) {
                stop();
                getParent().requestDisallowInterceptTouchEvent(true);
                gripScale = scale();
                anchor = pad;
                gripX = x;
                edge = x < getWidth() / 2f ? -1 : 1;
                gripValue = edge < 0 ? range.start : range.end();
                dragging = true;
                listener.scrub(range.start, true);
                return true;
            }
        }
        if (edge != 0) {
            if (action == MotionEvent.ACTION_MOVE) {
                gripValue += (event.getX() - gripX) / gripScale;
                gripX = event.getX();
                changeEdge();
                removeCallbacks(extend);
                postDelayed(extend, 100);
            } else if (action == MotionEvent.ACTION_UP || action == MotionEvent.ACTION_CANCEL ||
                       action == MotionEvent.ACTION_POINTER_UP) stop();
            return true;
        }
        gesture.onTouchEvent(event);
        if (action == MotionEvent.ACTION_CANCEL || (action == MotionEvent.ACTION_UP && scroll.isFinished())) stop();
        return true;
    }

    void stop() {
        removeCallbacks(extend);
        edge = 0;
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
        float spanWidth = range.length * px;
        float left = edge == 0 ? (w - spanWidth) / 2 : edge < 0 ? w - anchor - spanWidth : anchor;
        float right = left + spanWidth;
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
        for (float center : new float[]{left - 9 * density, right + 9 * density}) {
            paint.setColor(0xffe8a33d);
            c.drawRoundRect(center - 11*density, 0, center + 11*density, h, 6*density, 6*density, paint);
            paint.setColor(0xff483319);
            c.drawRoundRect(center - 2*density, h/2 - 11*density, center + 2*density, h/2 + 11*density,
                2*density, 2*density, paint);
        }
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
        removeCallbacks(extend);
        scroll.forceFinished(true);
        flinging = false;
        dragging = false;
        images.evictAll();
        worker.execute(() -> { if (reader != null) try { reader.release(); } catch (Exception ignored) {} });
        worker.shutdown();
    }
}
