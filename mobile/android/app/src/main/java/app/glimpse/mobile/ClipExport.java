package app.glimpse.mobile;

import android.content.Context;
import android.net.Uri;
import androidx.core.content.FileProvider;
import androidx.media3.common.MediaItem;
import androidx.media3.transformer.Composition;
import androidx.media3.transformer.EditedMediaItem;
import androidx.media3.transformer.ExportException;
import androidx.media3.transformer.ExportResult;
import androidx.media3.transformer.Transformer;
import java.io.File;
import java.util.UUID;

// One foreground export. Only a completed MP4 can cross the upload boundary.
final class ClipExport {
    interface Callback {
        void ready(Uri uri, long bytes);
        void failed();
    }

    private Transformer transformer;
    private File output;
    private boolean finished;

    void start(Context context, Uri source, TrimRange range, boolean muted, Callback callback) {
        File dir = new File(context.getCacheDir(), "moment-exports");
        try {
            if (!dir.isDirectory() && !dir.mkdirs()) { callback.failed(); return; }
            output = new File(dir, UUID.randomUUID() + ".mp4");
            MediaItem item = new MediaItem.Builder().setUri(source)
                .setClippingConfiguration(new MediaItem.ClippingConfiguration.Builder()
                    .setStartPositionMs(range.startMs()).setEndPositionMs(range.endMs()).build())
                .build();
            EditedMediaItem clip = new EditedMediaItem.Builder(item).setRemoveAudio(muted).build();
            transformer = new Transformer.Builder(context).addListener(new Transformer.Listener() {
                @Override public void onCompleted(Composition composition, ExportResult result) {
                    if (finished) return;
                    transformer = null;
                    long bytes = output.length();
                    if (bytes < 1 || result.videoFrameCount < 1) { callback.failed(); return; }
                    Uri uri;
                    try {
                        uri = FileProvider.getUriForFile(context, context.getPackageName() + ".fileprovider", output);
                    } catch (RuntimeException invalid) { callback.failed(); return; }
                    finished = true;
                    callback.ready(uri, bytes);
                }

                @Override public void onError(Composition composition, ExportResult result, ExportException error) {
                    if (finished) return;
                    transformer = null;
                    callback.failed();
                }
            }).build();
            transformer.start(clip, output.getAbsolutePath());
        } catch (RuntimeException unsupported) { callback.failed(); }
    }

    void cancel() {
        if (finished) return;
        finished = true;
        if (transformer != null) transformer.cancel();
        if (output != null) output.delete();
    }

    // Pending uploads are resumable for one day. Leave an extra day for recent exports.
    static void prune(Context context) {
        File[] files = new File(context.getCacheDir(), "moment-exports").listFiles();
        if (files == null) return;
        long cutoff = System.currentTimeMillis() - 48L * 3600000L;
        for (File file : files)
            if (file.getName().endsWith(".mp4") && file.lastModified() < cutoff) file.delete();
    }
}
