package app.glimpse.mobile;

import android.Manifest;
import android.app.Activity;
import android.content.ContentResolver;
import android.content.ContentUris;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.graphics.Bitmap;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.provider.MediaStore;
import android.provider.Settings;
import android.util.Size;
import androidx.activity.result.ActivityResult;
import androidx.core.content.ContextCompat;
import com.getcapacitor.JSArray;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.ActivityCallback;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.getcapacitor.annotation.Permission;
import com.getcapacitor.annotation.PermissionCallback;
import java.io.File;
import java.io.FileOutputStream;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * The phone's photo library (newest first, with the day each was taken), thumbnails for it, and the camera.
 * Items look like { id, uri, kind: "video"|"photo", mime, name, size, taken (ms), duration (s), width, height }.
 */
@CapacitorPlugin(
    name = "GlimpseMedia",
    permissions = {
        @Permission(alias = "media", strings = { Manifest.permission.READ_MEDIA_IMAGES, Manifest.permission.READ_MEDIA_VIDEO }),
        @Permission(alias = "partial", strings = { "android.permission.READ_MEDIA_VISUAL_USER_SELECTED" }),
        @Permission(alias = "storage", strings = { Manifest.permission.READ_EXTERNAL_STORAGE })
    }
)
public class GlimpseMediaPlugin extends Plugin {
    private final ExecutorService work = Executors.newFixedThreadPool(3);
    @PluginMethod
    public void mashWifi(PluginCall call) {
        JSObject result=new JSObject();
        result.put("connected",PhoneMash.wifiConnected(getContext()));
        call.resolve(result);
    }

    @PluginMethod
    public void offlineMash(PluginCall call) {
        String tag=call.getString("tag",""), project=call.getString("project","");
        if(!tag.matches("[a-zA-Z0-9_-]{43}") || !project.matches("[a-zA-Z0-9_-]{1,60}")){
            call.reject("Invalid offline selection."); return;
        }
        File file=new File(getContext().getNoBackupFilesDir(),"mash-library/"+tag+"/"+project+".json");
        try {
            if(!file.isFile() || file.length()>120000) throw new java.io.IOException();
            String cuts;
            try(java.io.BufferedReader reader=new java.io.BufferedReader(new java.io.FileReader(file))){
                cuts=reader.readLine();
            }
            Intent intent=new Intent(getContext(),SequenceActivity.class)
                .putExtra("offlineTag",tag).putExtra("cuts",cuts);
            startActivityForResult(call,intent,"sequenceResult");
        } catch(Exception e){call.reject("No saved clips for this project yet.");}
    }

    // A killed process cannot run finally. Reclaim interrupted downloads once on the next launch.
    private static final java.util.concurrent.atomic.AtomicBoolean cleaned=new java.util.concurrent.atomic.AtomicBoolean();
    @Override public void load() {
        super.load();
        if(cleaned.compareAndSet(false,true)) {
            work.execute(()->{
                synchronized(GlimpseMediaPlugin.this) {
                    if(mash!=null) return;
                    PhoneMash.erase(new File(getContext().getCacheDir(),"phone-mash-v1"));
                    for(File dir:getContext().getExternalCacheDirs())
                        if(dir!=null) PhoneMash.erase(new File(dir,"phone-mash-v1"));
                }
            });
        }
    }

    private volatile PhoneMash mash;
    @PluginMethod
    public void inspectMash(PluginCall call) {
        work.execute(() -> {
            try { call.resolve(new PhoneMash(getContext(),call).inspect()); }
            catch(Exception e){ call.reject("Couldn’t check device storage."); }
        });
    }

    @PluginMethod
    public synchronized void phoneMash(PluginCall call) {
        if(mash!=null){ call.reject("An export is already running."); return; }
        try {
            PhoneMash next=new PhoneMash(getContext(),call);
            mash=next;
            work.execute(()->{
                try { next.run(); }
                finally { mash=null; }
            });
        } catch(Exception e){ call.reject("Invalid phone mash."); }
    }

    @PluginMethod
    public void mashStatus(PluginCall call) {
        PhoneMash job=mash;
        JSObject info=new JSObject();
        info.put("status",job==null ? "" : job.status);
        call.resolve(info);
    }

    @PluginMethod
    public void cancelMash(PluginCall call) {
        PhoneMash job=mash;
        if(job!=null) job.cancel();
        call.resolve();
    }

    @PluginMethod
    public synchronized void clearMashLibrary(PluginCall call) {
        PhoneMash job=mash;
        if(job!=null) job.cancel();
        PhoneMash.erase(new java.io.File(getContext().getNoBackupFilesDir(),"mash-library"));
        call.resolve();
    }

    @Override protected void handleOnDestroy(){
        PhoneMash job=mash;
        if(job!=null) job.cancel();
        super.handleOnDestroy();
    }

    // ---------- Access ----------

    private boolean granted(String p) {
        return ContextCompat.checkSelfPermission(getContext(), p) == PackageManager.PERMISSION_GRANTED;
    }

    /** "full", "partial" (Android 14+: only the photos the person picked) or "none". */
    private String access() {
        if (Build.VERSION.SDK_INT >= 33) {
            if (granted(Manifest.permission.READ_MEDIA_IMAGES) && granted(Manifest.permission.READ_MEDIA_VIDEO)) return "full";
            if (Build.VERSION.SDK_INT >= 34 && granted("android.permission.READ_MEDIA_VISUAL_USER_SELECTED")) return "partial";
            return "none";
        }
        return granted(Manifest.permission.READ_EXTERNAL_STORAGE) ? "full" : "none";
    }

    @PluginMethod
    public void access(PluginCall call) {
        JSObject r = new JSObject();
        r.put("access", access());
        call.resolve(r);
    }

    /** Asks for access (again). With partial access this is also how the person picks more photos. */
    @PluginMethod
    public void requestAccess(PluginCall call) {
        if (Build.VERSION.SDK_INT >= 34) requestPermissionForAliases(new String[] { "media", "partial" }, call, "accessResult");
        else if (Build.VERSION.SDK_INT >= 33) requestPermissionForAlias("media", call, "accessResult");
        else requestPermissionForAlias("storage", call, "accessResult");
    }

    @PermissionCallback
    private void accessResult(PluginCall call) {
        access(call);
    }

    @PluginMethod
    public void openSettings(PluginCall call) {
        Intent i = new Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.fromParts("package", getContext().getPackageName(), null));
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        getContext().startActivity(i);
        call.resolve();
    }

    // ---------- Library ----------

    private static final String TAKEN = "datetaken";
    // When a file has no "date taken" (often downloads and shared videos), its last-modified time stands in.
    private static final String WHEN = "COALESCE(datetaken, date_modified*1000)";

    /** Up to `limit` items taken before `before` (newest first), or after `after` (oldest first). Times in ms. */
    @PluginMethod
    public void list(PluginCall call) {
        if (access().equals("none")) {
            call.reject("No access to photos and videos", "NO_ACCESS");
            return;
        }
        final Long before = GlimpseUploadsPlugin.num(call, "before", null);
        final Long after = GlimpseUploadsPlugin.num(call, "after", null);
        final int limit = Math.max(1, Math.min(500, call.getInt("limit", 150)));
        work.execute(() -> {
            try {
                JSArray items = new JSArray();
                String sel = "(" + MediaStore.Files.FileColumns.MEDIA_TYPE + "=? OR " + MediaStore.Files.FileColumns.MEDIA_TYPE + "=?)";
                java.util.List<String> args = new java.util.ArrayList<>();
                args.add(String.valueOf(MediaStore.Files.FileColumns.MEDIA_TYPE_IMAGE));
                args.add(String.valueOf(MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO));
                // Written in as numbers: arguments bind as text, and SQLite counts every number as less than any text.
                if (before != null) sel += " AND " + WHEN + "<" + before.longValue();
                if (after != null) sel += " AND " + WHEN + ">=" + after.longValue();
                String order = WHEN + (after != null ? " ASC" : " DESC");
                try (Cursor c = query(MediaStore.Files.getContentUri("external"), sel, args.toArray(new String[0]), order, limit)) {
                    while (c != null && c.moveToNext()) items.put(describe(c, null));
                }
                JSObject r = new JSObject();
                r.put("items", items);
                call.resolve(r);
            } catch (Exception e) {
                call.reject("Couldn't read your photos and videos: " + e.getMessage());
            }
        });
    }

    private static final String[] COLS = {
        MediaStore.Files.FileColumns._ID,
        MediaStore.Files.FileColumns.MEDIA_TYPE,
        MediaStore.MediaColumns.MIME_TYPE,
        MediaStore.MediaColumns.DISPLAY_NAME,
        MediaStore.MediaColumns.SIZE,
        TAKEN,
        MediaStore.MediaColumns.DATE_ADDED,
        MediaStore.MediaColumns.DATE_MODIFIED,
        "duration",
        MediaStore.MediaColumns.WIDTH,
        MediaStore.MediaColumns.HEIGHT,
        "orientation"
    };

    private Cursor query(Uri uri, String sel, String[] args, String order, int limit) {
        ContentResolver cr = getContext().getContentResolver();
        if (Build.VERSION.SDK_INT >= 26) {
            Bundle q = new Bundle();
            if (sel != null) {
                q.putString(ContentResolver.QUERY_ARG_SQL_SELECTION, sel);
                q.putStringArray(ContentResolver.QUERY_ARG_SQL_SELECTION_ARGS, args);
            }
            if (order != null) q.putString(ContentResolver.QUERY_ARG_SQL_SORT_ORDER, order);
            if (limit > 0) q.putInt(ContentResolver.QUERY_ARG_LIMIT, limit);
            return cr.query(uri, COLS, q, null);
        }
        return cr.query(uri, COLS, sel, args, order != null && limit > 0 ? order + " LIMIT " + limit : order);
    }

    private static long num(Cursor c, String col) {
        int i = c.getColumnIndex(col);
        return i < 0 || c.isNull(i) ? 0 : c.getLong(i);
    }

    private static String text(Cursor c, String col) {
        int i = c.getColumnIndex(col);
        return i < 0 || c.isNull(i) ? null : c.getString(i);
    }

    /** One row as an item. `uri` is given for a single item (camera result); otherwise it's built from the id. */
    private JSObject describe(Cursor c, Uri uri) {
        long id = num(c, MediaStore.Files.FileColumns._ID);
        String mime = text(c, MediaStore.MediaColumns.MIME_TYPE);
        long type = num(c, MediaStore.Files.FileColumns.MEDIA_TYPE);
        boolean video = type == MediaStore.Files.FileColumns.MEDIA_TYPE_VIDEO || (mime != null && mime.startsWith("video/"));
        if (uri == null) uri = ContentUris.withAppendedId(video ? MediaStore.Video.Media.EXTERNAL_CONTENT_URI : MediaStore.Images.Media.EXTERNAL_CONTENT_URI, id);
        long taken = num(c, TAKEN);
        if (taken <= 0) taken = num(c, MediaStore.MediaColumns.DATE_MODIFIED) * 1000;
        if (taken <= 0) taken = num(c, MediaStore.MediaColumns.DATE_ADDED) * 1000;
        long w = num(c, MediaStore.MediaColumns.WIDTH), h = num(c, MediaStore.MediaColumns.HEIGHT);
        long rot = num(c, "orientation");
        if (rot == 90 || rot == 270) {
            long t = w;
            w = h;
            h = t;
        }
        JSObject o = new JSObject();
        o.put("id", String.valueOf(id));
        o.put("uri", uri.toString());
        o.put("kind", video ? "video" : "photo");
        o.put("mime", mime != null ? mime : video ? "video/mp4" : "image/jpeg");
        o.put("name", text(c, MediaStore.MediaColumns.DISPLAY_NAME));
        o.put("size", num(c, MediaStore.MediaColumns.SIZE));
        o.put("taken", taken);
        o.put("duration", num(c, "duration") / 1000.0);
        o.put("width", w);
        o.put("height", h);
        return o;
    }

    /** Small JPEG thumbnails, cached. Takes { items: [{ id, uri, kind }], size } and returns { paths: { id: path } }. */
    @PluginMethod
    public void thumbnails(PluginCall call) {
        final JSONArray items = call.getArray("items");
        final int size = Math.max(64, Math.min(512, call.getInt("size", 256)));
        if (items == null) {
            call.reject("No items");
            return;
        }
        work.execute(() -> {
            JSObject paths = new JSObject();
            File dir = new File(getContext().getCacheDir(), "thumbs");
            dir.mkdirs();
            for (int i = 0; i < items.length(); i++) {
                JSONObject it = items.optJSONObject(i);
                if (it == null) continue;
                String id = it.optString("id");
                File f = new File(dir, id.replaceAll("[^\\w-]", "_") + "_" + size + ".jpg");
                try {
                    if (!f.exists()) {
                        Bitmap b = thumb(Uri.parse(it.optString("uri")), id, "video".equals(it.optString("kind")), size);
                        if (b == null) continue;
                        try (FileOutputStream out = new FileOutputStream(f)) {
                            b.compress(Bitmap.CompressFormat.JPEG, 78, out);
                        }
                        b.recycle();
                    }
                    paths.put(id, f.getAbsolutePath());
                } catch (Exception e) {
                    // No thumbnail for this one; the gallery shows a plain tile.
                }
            }
            JSObject r = new JSObject();
            r.put("paths", paths);
            call.resolve(r);
        });
    }

    @SuppressWarnings("deprecation")
    private Bitmap thumb(Uri uri, String id, boolean video, int size) throws Exception {
        ContentResolver cr = getContext().getContentResolver();
        if (Build.VERSION.SDK_INT >= 29) return cr.loadThumbnail(uri, new Size(size, size), null);
        long n = Long.parseLong(id);
        return video
            ? MediaStore.Video.Thumbnails.getThumbnail(cr, n, MediaStore.Video.Thumbnails.MINI_KIND, null)
            : MediaStore.Images.Thumbnails.getThumbnail(cr, n, MediaStore.Images.Thumbnails.MINI_KIND, null);
    }

    /** Still frames from a phone video, for the trim filmstrip: { uri, times: [s], width } → { frames: [dataUrl|null] }. */
    @PluginMethod
    public void frames(PluginCall call) {
        final String uri = call.getString("uri");
        final int option = call.getBoolean("exact", false) ? android.media.MediaMetadataRetriever.OPTION_CLOSEST
            : android.media.MediaMetadataRetriever.OPTION_CLOSEST_SYNC;
        final JSONArray times = call.getArray("times");
        final int width = Math.max(32, Math.min(720, call.getInt("width", 120)));
        if (uri == null || times == null) {
            call.reject("Missing video");
            return;
        }
        work.execute(() -> {
            android.media.MediaMetadataRetriever mr = new android.media.MediaMetadataRetriever();
            JSArray out = new JSArray();
            try {
                mr.setDataSource(getContext(), Uri.parse(uri));
                for (int i = 0; i < times.length(); i++) {
                    long us = (long) (times.optDouble(i, 0) * 1e6);
                    // Android 8.1+: decode straight to a small bitmap. A full-size frame from a 4K video is ~30 MB each,
                    // slow to make and it starves the trim preview of the phone's video decoder while the strip fills in.
                    Bitmap b = android.os.Build.VERSION.SDK_INT >= 27
                        ? mr.getScaledFrameAtTime(us, option, width, width * 4)
                        : mr.getFrameAtTime(us, option);
                    if (b == null) {
                        out.put(JSONObject.NULL);
                        continue;
                    }
                    int h = Math.max(1, Math.round(b.getHeight() * (width / (float) b.getWidth())));
                    Bitmap sm = Bitmap.createScaledBitmap(b, width, h, true);
                    java.io.ByteArrayOutputStream bytes = new java.io.ByteArrayOutputStream();
                    sm.compress(Bitmap.CompressFormat.JPEG, 70, bytes);
                    out.put("data:image/jpeg;base64," + android.util.Base64.encodeToString(bytes.toByteArray(), android.util.Base64.NO_WRAP));
                    if (sm != b) sm.recycle();
                    b.recycle();
                }
                JSObject r = new JSObject();
                r.put("frames", out);
                call.resolve(r);
            } catch (Exception e) {
                call.reject("Couldn't read frames from that video");
            } finally {
                try {
                    mr.release();
                } catch (Exception ignored) {
                    // Already released.
                }
            }
        });
    }

    // ---------- Saving and sharing mashes ----------

    /** Downloads { url, name } into the app's cache (for Share or Save). Events "download": { received, total }. */
    @PluginMethod
    public void fetchToCache(PluginCall call) {
        final String url = call.getString("url");
        final String name = call.getString("name", "glimpse.mp4").replaceAll("[\\/:*?\"<>|]", "_");
        if (url == null || !(url.startsWith("http://") || url.startsWith("https://"))) {
            call.reject("No link to download.");
            return;
        }
        work.execute(() -> {
            File dir = new File(getContext().getCacheDir(), "shared");
            dir.mkdirs();
            File[] old = dir.listFiles();
            if (old != null) for (File o : old) o.delete();
            File out = new File(dir, name);
            java.net.HttpURLConnection c = null;
            try {
                c = (java.net.HttpURLConnection) new java.net.URL(url).openConnection();
                c.setConnectTimeout(20000);
                c.setReadTimeout(60000);
                c.setRequestProperty("X-Glimpse-App", "1");
                if (c.getResponseCode() != 200) throw new Exception("the server answered " + c.getResponseCode());
                long total = c.getContentLengthLong(), got = 0, tick = 0;
                try (java.io.InputStream in = c.getInputStream(); java.io.OutputStream o = new FileOutputStream(out)) {
                    byte[] buf = new byte[64 * 1024];
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        o.write(buf, 0, n);
                        got += n;
                        long now = System.currentTimeMillis();
                        if (now - tick > 250) {
                            tick = now;
                            JSObject p = new JSObject();
                            p.put("received", got);
                            p.put("total", total);
                            notifyListeners("download", p);
                        }
                    }
                }
                JSObject r = new JSObject();
                r.put("path", out.getAbsolutePath());
                call.resolve(r);
            } catch (Exception e) {
                out.delete();
                call.reject("Couldn't download it: " + e.getMessage());
            } finally {
                if (c != null) c.disconnect();
            }
        });
    }

    /** Copies a downloaded video { path, name } into the phone's gallery, in Movies/Glimpse (Android 10 and later). */
    @PluginMethod
    public void saveToGallery(PluginCall call) {
        final String path = call.getString("path");
        final String name = call.getString("name", "Glimpse.mp4");
        if (Build.VERSION.SDK_INT < 29) {
            call.reject("Saving to the gallery needs Android 10 or later. Use Share instead.");
            return;
        }
        work.execute(() -> {
            File src = path != null ? new File(path) : null;
            if (src == null || !src.exists()) {
                call.reject("The video is missing. Try again.");
                return;
            }
            ContentResolver cr = getContext().getContentResolver();
            android.content.ContentValues v = new android.content.ContentValues();
            v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
            v.put(MediaStore.MediaColumns.MIME_TYPE, "video/mp4");
            v.put(MediaStore.MediaColumns.RELATIVE_PATH, "Movies/Glimpse");
            v.put(MediaStore.MediaColumns.IS_PENDING, 1);
            Uri uri = cr.insert(MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY), v);
            if (uri == null) {
                call.reject("The gallery didn't accept the video.");
                return;
            }
            try (java.io.InputStream in = new java.io.FileInputStream(src); java.io.OutputStream o = cr.openOutputStream(uri)) {
                byte[] buf = new byte[64 * 1024];
                int n;
                while ((n = in.read(buf)) > 0) o.write(buf, 0, n);
                android.content.ContentValues done = new android.content.ContentValues();
                done.put(MediaStore.MediaColumns.IS_PENDING, 0);
                cr.update(uri, done, null, null);
                call.resolve();
            } catch (Exception e) {
                cr.delete(uri, null, null);
                call.reject("Couldn't save it: " + e.getMessage());
            }
        });
    }

    // ---------- Camera ----------

    /** Films a video with the phone's camera app. Resolves to the new item, or { cancelled: true }. */
    @PluginMethod
    public void record(PluginCall call) {
        Intent i = new Intent(MediaStore.ACTION_VIDEO_CAPTURE);
        i.putExtra(MediaStore.EXTRA_VIDEO_QUALITY, 1);
        if (i.resolveActivity(getContext().getPackageManager()) == null) {
            call.reject("This phone has no camera app that can film video.");
            return;
        }
        startActivityForResult(call, i, "recorded");
    }

    @ActivityCallback
    private void recorded(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Uri uri = result.getData() != null ? result.getData().getData() : null;
        if (result.getResultCode() != Activity.RESULT_OK || uri == null) {
            JSObject r = new JSObject();
            r.put("cancelled", true);
            call.resolve(r);
            return;
        }
        work.execute(() -> {
            // Every column, since camera apps may hand back their own kind of link with fewer of them.
            try (Cursor c = getContext().getContentResolver().query(uri, null, null, null, null)) {
                JSObject o;
                if (c != null && c.moveToFirst()) o = describe(c, uri);
                else {
                    o = new JSObject();
                    o.put("uri", uri.toString());
                    o.put("kind", "video");
                    o.put("mime", "video/mp4");
                    o.put("taken", System.currentTimeMillis());
                }
                o.put("taken", System.currentTimeMillis());
                if (o.optString("name", "").isEmpty()) o.put("name", "Glimpse.mp4");
                if (o.optLong("size", 0) <= 0) {
                    try (android.content.res.AssetFileDescriptor fd = getContext().getContentResolver().openAssetFileDescriptor(uri, "r")) {
                        if (fd != null) o.put("size", fd.getLength());
                    }
                }
                call.resolve(o);
            } catch (Exception e) {
                call.reject("Couldn't open the video you just filmed: " + e.getMessage());
            }
        });
    }

    @PluginMethod
    public void previewSequence(PluginCall call) {
        JSArray cuts = call.getArray("cuts");
        String server = call.getString("server", "");
        String key = call.getString("key", "");
        Uri host = Uri.parse(server);
        if (cuts == null || cuts.length() < 1 || cuts.length() > 365 || cuts.toString().length() > 120000
                || key.isEmpty() || host.getHost() == null || host.getQuery() != null || host.getFragment() != null
                || !("https".equals(host.getScheme()) || "http".equals(host.getScheme()))) {
            call.reject("Invalid preview");
            return;
        }
        work.execute(() -> ClipExport.prune(getContext()));
        Intent intent = new Intent(getContext(), SequenceActivity.class)
            .putExtra("server", server).putExtra("key", key).putExtra("cuts", cuts.toString());
        startActivityForResult(call, intent, "sequenceResult");
    }

    @ActivityCallback
    private void sequenceResult(PluginCall call, ActivityResult result) {
        if (call != null) call.resolve();
    }

    @PluginMethod
    public void editMoment(PluginCall call) {
        Uri uri = Uri.parse(call.getString("uri", ""));
        if (!"content".equals(uri.getScheme()) || !"media".equals(uri.getAuthority())) {
            call.reject("Expected a local MediaStore video");
            return;
        }
        work.execute(() -> ClipExport.prune(getContext()));
        Intent intent = new Intent(getContext(), MomentActivity.class).setData(uri)
            .putExtra("maximum", Math.min(360000, call.getInt("maximum", 100)))
            .putExtra("start", call.getInt("start", -1).intValue())
            .putExtra("length", call.getInt("length", 10).intValue())
            .putExtra("muted", call.getBoolean("muted", false).booleanValue());
        String filmed = call.getString("filmedLabel");
        String entry = call.getString("entryLabel");
        if (filmed != null && entry != null) intent.putExtra("filmedLabel", filmed).putExtra("entryLabel", entry);
        intent.putExtra("filmedOn", call.getString("filmedOn"));
        startActivityForResult(call, intent, "momentResult");
    }

    @ActivityCallback
    private void momentResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        JSObject out = new JSObject();
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null) {
            out.put("cancelled", true);
        } else {
            for (String key : new String[]{"start", "length", "duration"})
                out.put(key, data.getIntExtra(key, -1));
            out.put("muted", data.getBooleanExtra("muted", false));
            out.put("dateChoice", data.getIntExtra("dateChoice", 0));
            out.put("standard", data.getBooleanExtra("standard", false));
            if (data.getBooleanExtra("clipOnly", false)) {
                out.put("clipOnly", true);
                out.put("clipUri", data.getStringExtra("clipUri"));
                out.put("clipBytes", data.getLongExtra("clipBytes", 0L));
            }
        }
        call.resolve(out);
    }

    @PluginMethod
    public void chooseQueueFolder(PluginCall call) {
        Intent picker = new Intent(Intent.ACTION_OPEN_DOCUMENT_TREE)
            .putExtra(Intent.EXTRA_LOCAL_ONLY, true)
            .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION
                | Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION | Intent.FLAG_GRANT_PREFIX_URI_PERMISSION);
        startActivityForResult(call, picker, "queueFolderResult");
    }

    @ActivityCallback
    private void queueFolderResult(PluginCall call, ActivityResult result) {
        if (call == null) return;
        Intent data = result.getData();
        if (result.getResultCode() != Activity.RESULT_OK || data == null || data.getData() == null) {
            call.resolve();
            return;
        }
        work.execute(() -> {
            try { call.resolve(new QueueStorage(getContext()).select(data.getData())); }
            catch (Exception e) { call.reject("Choose a writable local folder on the phone, SD card or USB drive."); }
        });
    }

    @PluginMethod
    public void pinClip(PluginCall call) {
        work.execute(() -> {
            try {
                call.resolve(new QueueStorage(getContext()).pin(Uri.parse(call.getString("uri", "")),
                    call.getData().optLong("size", 0), call.getString("tree", "")));
            } catch (Exception error) {
                call.reject("Couldn’t keep a temporary copy. Check free space, video access and the selected drive, or wait for upload to finish.");
            }
        });
    }

    @PluginMethod
    public void releaseClip(PluginCall call) {
        work.execute(() -> {
            try { new QueueStorage(getContext()).release(call.getString("name", "")); call.resolve(); }
            catch (Exception e) { call.reject("Reconnect the drive to clean up the temporary copy."); }
        });
    }

    @PluginMethod
    public void pruneQueue(PluginCall call) {
        JSONArray keep = call.getArray("keep");
        if (keep == null) { call.reject("Missing queue"); return; }
        work.execute(() -> {
            new QueueStorage(getContext()).prune(keep);
            call.resolve();
        });
    }
}
