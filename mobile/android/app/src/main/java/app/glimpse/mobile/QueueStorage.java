package app.glimpse.mobile;

import android.content.*;
import android.database.Cursor;
import android.net.Uri;
import android.provider.DocumentsContract;
import android.provider.DocumentsContract.Document;
import androidx.core.content.FileProvider;
import com.getcapacitor.JSObject;
import java.io.*;
import java.util.*;
import org.json.JSONArray;

/** Staging is independent of the original gallery item. Never delete a picker-supplied URI. */
final class QueueStorage {
    private final Context context;
    private final ContentResolver resolver;
    private final SharedPreferences registry;
    private final File directory;
    private final String authority;

    QueueStorage(Context context) {
        this.context = context;
        resolver = context.getContentResolver();
        registry = context.getSharedPreferences("queued-files", Context.MODE_PRIVATE);
        directory = new File(context.getFilesDir(), "queued-clips");
        authority = context.getPackageName() + ".fileprovider";
    }

    private Uri folder(Uri tree) throws IOException {
        if (!"content".equals(tree.getScheme()) || !"com.android.externalstorage.documents".equals(tree.getAuthority()))
            throw new IOException();
        return DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree));
    }

    JSObject select(Uri tree) throws IOException {
        Uri parent = folder(tree);
        try (Cursor c = resolver.query(parent, new String[]{Document.COLUMN_DISPLAY_NAME, Document.COLUMN_FLAGS},
                null, null, null)) {
            if (c == null || !c.moveToFirst() || (c.getInt(1) & Document.FLAG_DIR_SUPPORTS_CREATE) == 0)
                throw new IOException();
            resolver.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_GRANT_WRITE_URI_PERMISSION);
            JSObject choice = new JSObject();
            choice.put("tree", tree.toString());
            choice.put("label", c.getString(0));
            return choice;
        }
    }

    private static boolean valid(String name) { return name != null && name.matches("[0-9a-f-]{36}[.]mp4"); }

    JSObject pin(Uri source, long size, String tree) throws Exception {
        if (size <= 0) throw new IOException();
        File export = null;
        if (authority.equals(source.getAuthority()) && valid(source.getLastPathSegment())) {
            export = new File(new File(context.getCacheDir(), "moment-exports"), source.getLastPathSegment());
            if (!source.equals(FileProvider.getUriForFile(context, authority, export)) || export.length() != size)
                throw new IOException();
        } else if (!"content".equals(source.getScheme()) || !"media".equals(source.getAuthority())
                || !source.getPath().matches("/[^/]+/video/media/[0-9]+")) throw new IOException();

        String name = UUID.randomUUID() + ".mp4";
        Uri target;
        File internal = null;
        if (tree.isEmpty()) {
            if (!directory.isDirectory() && !directory.mkdirs()) throw new IOException();
            internal = new File(directory, name);
            target = FileProvider.getUriForFile(context, authority, internal);
        } else {
            target = DocumentsContract.createDocument(resolver, folder(Uri.parse(tree)), "video/mp4", name);
            if (target == null) throw new IOException();
        }
        try {
            if (!registry.edit().putString(name, target.toString()).putLong("at:" + name, System.currentTimeMillis()).commit())
                throw new IOException();
            boolean linked = false;
            if (internal != null && export != null) {
                try {
                    android.system.Os.link(export.getAbsolutePath(), internal.getAbsolutePath());
                    linked = true;
                } catch (android.system.ErrnoException ignored) { /* Different file systems. */ }
            }
            if (!linked) {
                if (internal != null && directory.getUsableSpace() - size < 64L * 1024 * 1024) throw new IOException();
                try (InputStream in = resolver.openInputStream(source);
                     OutputStream out = resolver.openOutputStream(target, "w")) {
                    if (in == null || out == null) throw new IOException();
                    byte[] buf = new byte[131072];
                    long bytes = 0;
                    int n;
                    while ((n = in.read(buf)) != -1) {
                        bytes += n;
                        if (bytes > size) throw new IOException();
                        out.write(buf, 0, n);
                    }
                    if (bytes != size) throw new IOException();
                    out.flush();
                    if (out instanceof FileOutputStream) ((FileOutputStream) out).getFD().sync();
                }
            }
            try (android.content.res.AssetFileDescriptor fd = resolver.openAssetFileDescriptor(target, "r")) {
                if (fd == null || fd.getLength() != size) throw new IOException();
            }
            JSObject result = new JSObject();
            result.put("name", name);
            result.put("uri", target.toString());
            return result;
        } catch (Exception e) {
            try { release(name); } catch (Exception ignored) {}
            throw e;
        }
    }

    void release(String name) throws IOException {
        if (!valid(name)) throw new IOException();
        String value = registry.getString(name, null);
        if (value == null) return;
        Uri target = Uri.parse(value);
        if (authority.equals(target.getAuthority())) {
            File file = new File(directory, name);
            if (!file.delete() && file.exists()) throw new IOException();
        } else {
            // Retry removal when the same drive is mounted again.
            registry.edit().putLong("at:" + name, 0L).apply();
            if (!DocumentsContract.deleteDocument(resolver, target)) throw new IOException();
        }
        registry.edit().remove(name).remove("at:" + name).apply();
    }

    void prune(JSONArray keep) {
        Set<String> saved = new HashSet<>();
        for (int i = 0; i < keep.length(); i++) saved.add(keep.optString(i));
        long cutoff = System.currentTimeMillis() - 48L * 3600000L;
        for (String name : registry.getAll().keySet()) {
            if (valid(name) && !saved.contains(name) && registry.getLong("at:" + name, Long.MAX_VALUE) < cutoff)
                try { release(name); } catch (Exception ignored) { /* Drive offline. */ }
        }
    }
}
