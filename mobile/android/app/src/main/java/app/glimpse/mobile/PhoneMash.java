package app.glimpse.mobile;

import android.content.*;
import android.net.*;
import android.os.*;
import android.provider.DocumentsContract;
import android.provider.MediaStore;
import androidx.media3.common.*;
import androidx.media3.effect.Presentation;
import androidx.media3.transformer.*;
import com.getcapacitor.JSObject;
import com.getcapacitor.PluginCall;
import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.*;
import java.util.concurrent.*;
import org.json.*;

/** One foreground export. Only the user's own originals can leave the job directory as reusable sources. */
final class PhoneMash {
    private final Context context;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final File library;
    private final PluginCall call;
    private final Uri endpoint;
    private final String token, project;
    private final JSONArray cuts;
    private final boolean wifi, keep, offlineOnly;
    private final long limit;
    private final List<File> volumes = new ArrayList<>();

    private volatile HttpURLConnection active;
    private volatile boolean cancelled;
    volatile String status = "Preparing…";
    private Transformer transformer;
    private final CompletableFuture<Boolean> done = new CompletableFuture<>();

    PhoneMash(Context context, PluginCall call) throws Exception {
        this.context = context;
        this.call = call;
        Uri server = Uri.parse(call.getString("server",""));
        token = call.getString("token","");
        project = call.getString("project","");
        cuts = call.getArray("cuts");
        String tag = call.getString("tag","");
        if (server.getHost()==null || !Arrays.asList("http","https").contains(server.getScheme())
                || server.getQuery()!=null || server.getFragment()!=null || token.isEmpty()
                || !tag.matches("[\\w-]{43}") || !project.matches("[\\w-]+")
                || cuts==null || cuts.length()<1 || cuts.length()>365) throw new IOException();
        endpoint = server.buildUpon().appendPath("api").appendPath("phone-mash")
            .appendQueryParameter("project",project).build();
        wifi = call.getBoolean("wifi",true);
        offlineOnly = call.getBoolean("offlineOnly",false);
        keep = offlineOnly || call.getBoolean("keep",false);
        limit = Math.max(0,Math.min(64,call.getInt("limit",4))) * 1073741824L;
        library = new File(context.getNoBackupFilesDir(),"mash-library/"+tag);
        volumes.add(context.getCacheDir());
        for (File dir : context.getExternalCacheDirs())
            if (dir!=null && Environment.isExternalStorageRemovable(dir)) volumes.add(dir);
    }

    private static String field(JSONObject cut,String key) throws Exception {
        String value = cut.getString(key);
        if (!value.matches("[a-zA-Z0-9_-]{1,60}")) throw new IOException();
        return value;
    }
    private File cache(JSONObject cut) throws Exception {
        return new File(library,field(cut,"id")+".mp4");
    }
    private boolean cached(JSONObject cut) throws Exception {
        return cut.getBoolean("own") && cache(cut).isFile() && cache(cut).length()==cut.getLong("bytes");
    }
    private long used() {
        long bytes=0;
        File[] files=library.listFiles();
        if (files!=null) for (File f:files) bytes+=f.length();
        return bytes;
    }
    static boolean wifiConnected(Context context) {
        ConnectivityManager cm=context.getSystemService(ConnectivityManager.class);
        NetworkCapabilities caps=cm.getNetworkCapabilities(cm.getActiveNetwork());
        return caps!=null && caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI);
    }
    private void check() throws IOException {
        if (cancelled) throw new InterruptedIOException();
        if (wifi && !wifiConnected(context)) throw new IOException("Wi-Fi is required. Reconnect and try again.");
    }
    private long download, outputBudget, retain;
    JSObject inspect() throws Exception {
        Set<String> ids=new HashSet<>();
        long duration=0;
        int local=0;
        download=retain=0;
        for (int i=0;i<cuts.length();i++) {
            JSONObject c=cuts.getJSONObject(i);
            long bytes=c.getLong("bytes"), from=c.getLong("from"), to=c.getLong("to");
            field(c,"entry");
            if (bytes<=0 || from<0 || to<=from) throw new IOException();
            duration+=to-from;
            if (!ids.add(field(c,"id"))) continue;
            if (cached(c)) local++;
            else {
                download+=bytes;
                if (c.getBoolean("own")) retain+=bytes;
            }
        }
        outputBudget=32L*1024*1024+duration*3000L;
        JSObject info=new JSObject();
        info.put("bytes",download);
        info.put("local",local);
        info.put("total",ids.size());
        info.put("output",outputBudget);
        info.put("wifi",wifiConnected(context));
        info.put("used",used());
        info.put("retain",retain);
        JSONArray space=new JSONArray();
        for (File dir:volumes) space.put(dir.getUsableSpace());
        info.put("space",space);
        return info;
    }
    private HttpURLConnection request(Uri uri,String method) throws Exception {
        check();
        URL url=new URL(uri.toString());
        HttpURLConnection h;
        if(wifi){
            ConnectivityManager cm=context.getSystemService(ConnectivityManager.class);
            Network network=cm.getActiveNetwork();
            NetworkCapabilities caps=cm.getNetworkCapabilities(network);
            if(caps==null || !caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) throw new IOException();
            h=(HttpURLConnection)network.openConnection(url);
        } else h=(HttpURLConnection)url.openConnection();
        active=h;
        h.setRequestMethod(method);
        h.setUseCaches(false);
        h.setInstanceFollowRedirects(false);
        h.setConnectTimeout(15000);
        h.setReadTimeout(60000);
        h.setRequestProperty("Authorization","Bearer "+token);
        h.setRequestProperty("X-Glimpse-App","1");
        return h;
    }
    private long copy(InputStream in,OutputStream out,boolean network) throws Exception {
        byte[] buf=new byte[131072];
        int count;
        long n=0;
        while ((count=in.read(buf))!=-1) {
            if (cancelled) throw new InterruptedIOException();
            if (network && n/1048576 != (n+count)/1048576) check();
            out.write(buf,0,count);
            n+=count;
        }
        return n;
    }
    private Uri all() throws Exception {
        ArrayList<String> ids=new ArrayList<>();
        for(int i=0;i<cuts.length();i++) ids.add(field(cuts.getJSONObject(i),"entry"));
        return endpoint.buildUpon().appendQueryParameter("entries",String.join(",",ids)).build();
    }
    private void verify() throws Exception {
        HttpURLConnection h=request(all(),"POST");
        try {
            if (h.getResponseCode()!=200) throw new IOException();
            ByteArrayOutputStream data=new ByteArrayOutputStream();
            try(InputStream in=h.getInputStream()){copy(in,data,true);}
            JSONArray current=new JSONObject(data.toString("UTF-8")).getJSONArray("cuts");
            if(current.length()!=cuts.length()) throw new IOException();
            for(int i=0;i<cuts.length();i++)
                for(String k:new String[]{"entry","id","from","to","bytes","muted","own"})
                    if(!current.getJSONObject(i).getString(k).equals(cuts.getJSONObject(i).getString(k))) throw new IOException();
        } finally { active=null; h.disconnect(); }
    }
    private void download(JSONObject c,File file) throws Exception {
        Uri url=endpoint.buildUpon().appendQueryParameter("entries",field(c,"entry"))
            .appendQueryParameter("media",field(c,"id")).build();
        HttpURLConnection h=request(url,"GET");
        try {
            if(h.getResponseCode()!=200) throw new IOException();
            try(InputStream in=h.getInputStream(); OutputStream out=new FileOutputStream(file)){
                if(copy(in,out,true)!=c.getLong("bytes")) throw new IOException();
            }
        } finally { active=null; h.disconnect(); }
    }
    private void backup(File file) throws Exception {
        HttpURLConnection h=request(all(),"PUT");
        try {
            h.setDoOutput(true);
            h.setFixedLengthStreamingMode(file.length());
            h.setRequestProperty("Content-Type","video/mp4");
            try(InputStream in=new FileInputStream(file);OutputStream out=h.getOutputStream()){copy(in,out,true);}
            if(h.getResponseCode()!=200) throw new IOException();
        } finally { active=null; h.disconnect(); }
    }
    private void render(List<EditedMediaItem> edits,File output,boolean audio) {
        if(cancelled) return;
        try {
            Composition.Builder builder=new Composition.Builder(new EditedMediaItemSequence.Builder(edits).build());
            if(audio) builder.experimentalSetForceAudioTrack(true);
            if(call.getBoolean("sdr",false))
                builder.setHdrMode(Composition.HDR_MODE_TONE_MAP_HDR_TO_SDR_USING_OPEN_GL);
            transformer=new Transformer.Builder(context).addListener(new Transformer.Listener(){
                @Override public void onCompleted(Composition c,ExportResult result){
                    done.complete(result.videoFrameCount>0 && output.length()>0);
                }
                @Override public void onError(Composition c,ExportResult result,ExportException error){
                    done.complete(false);
                }
            }).build();
            transformer.start(builder.build(),output.getAbsolutePath());
        } catch(RuntimeException e){done.complete(false);}
    }
    void cancel() {
        cancelled=true;
        HttpURLConnection h=active;
        if(h!=null) new Thread(h::disconnect,"mash-cancel").start();
        main.post(()->{
            try { if(transformer!=null && !done.isDone()) transformer.cancel(); }
            finally { done.complete(false); }
        });
    }
    private void save(File file) throws Exception {
        ContentResolver resolver=context.getContentResolver();
        String name="Glimpse-"+System.currentTimeMillis()+".mp4";
        String tree=call.getString("tree","");
        Uri target;
        if(tree.isEmpty()){
            ContentValues v=new ContentValues();
            v.put(MediaStore.Video.Media.DISPLAY_NAME,name);
            v.put(MediaStore.Video.Media.MIME_TYPE,"video/mp4");
            v.put(MediaStore.Video.Media.RELATIVE_PATH,"Movies/Glimpse");
            v.put(MediaStore.Video.Media.IS_PENDING,1);
            target=resolver.insert(MediaStore.Video.Media.EXTERNAL_CONTENT_URI,v);
        } else {
            Uri dir=Uri.parse(tree);
            target=DocumentsContract.createDocument(resolver,DocumentsContract.buildDocumentUriUsingTree(dir,
                DocumentsContract.getTreeDocumentId(dir)),"video/mp4",name);
        }
        if(target==null) throw new IOException();
        try {
            try(InputStream in=new FileInputStream(file);OutputStream out=resolver.openOutputStream(target,"w")){
                if(copy(in,out,false)!=file.length()) throw new IOException();
            }
            if(tree.isEmpty()){
                ContentValues v=new ContentValues();
                v.put(MediaStore.Video.Media.IS_PENDING,0);
                if(resolver.update(target,v,null,null)!=1) throw new IOException();
            }
        } catch(Exception ex){
            if(tree.isEmpty()) resolver.delete(target,null,null);
            else DocumentsContract.deleteDocument(resolver,target);
            throw ex;
        }
    }
    private void saveLibrary(Map<String,File> sources) throws Exception {
        JSONArray local=new JSONArray();
        library.mkdirs();
        for(int i=0;i<cuts.length();i++){
            if(cancelled) throw new InterruptedIOException();
            JSONObject c=cuts.getJSONObject(i);
            if(!c.getBoolean("own")) continue;
            if(!cached(c)){
                File dest=cache(c), src=sources.get(field(c,"id"));
                if(!src.renameTo(dest)){
                    File tmp=new File(library,dest.getName()+".part");
                    try {
                        try(InputStream in=new FileInputStream(src);OutputStream out=new FileOutputStream(tmp)){
                            if(copy(in,out,false)!=src.length()) throw new IOException();
                        }
                        if(!tmp.renameTo(dest)) throw new IOException();
                    } finally { tmp.delete(); }
                }
            }
            JSONObject cut=new JSONObject();
            for(String k:new String[]{"id","from","to","muted"}) cut.put(k,c.get(k));
            cut.put("original",true);
            local.put(cut);
        }
        if(local.length()>0){
            File tmp=new File(library,project+".tmp");
            try(FileOutputStream out=new FileOutputStream(tmp)){
                out.write(local.toString().getBytes("UTF-8"));
            }
            if(!tmp.renameTo(new File(library,project+".json"))) throw new IOException();
        }
    }
    static void erase(File dir) {
        File[] list=dir.listFiles();
        if(list!=null) for(File child:list) {
            if(child.isDirectory()) erase(child);
            else child.delete();
        }
        dir.delete();
    }
    void run() {
        File folder=null;
        boolean saved=false, uploaded=false, retentionFailed=false;
        String failure="Check your connection and original sharing permissions.";
        try {
            inspect();
            if(!offlineOnly && Build.VERSION.SDK_INT<29 && call.getString("tree","").isEmpty()){
                failure="Select a writable destination folder for this Android version.";
                throw new IOException();
            }
            if(wifi && !wifiConnected(context)){
                failure="Connect to Wi-Fi or turn off Wi-Fi only.";
                throw new IOException();
            }
            verify();
            File root=volumes.get(call.getInt("volume",0));
            failure="Check available storage or choose another drive.";
            long required=download+(offlineOnly ? 0 : outputBudget);
            long internal=keep && !root.equals(volumes.get(0)) ? retain : 0;
            if(!offlineOnly && call.getString("tree","").isEmpty()) {
                if(root.equals(volumes.get(0))) required+=outputBudget;
                else internal+=outputBudget;
            }
            if(volumes.get(0).getUsableSpace()<internal) throw new IOException();
            if(root.getUsableSpace()<required || (keep && used()+retain>limit)) throw new IOException();
            folder=new File(root,"phone-mash-v1");
            erase(folder);
            if(!folder.mkdirs()) throw new IOException();
            Map<String,File> sources=new HashMap<>();
            ArrayList<EditedMediaItem> edits=new ArrayList<>();
            boolean audio=false;
            for(int i=0;i<cuts.length();i++) if(!cuts.getJSONObject(i).getBoolean("muted")) audio=true;
            for(int i=0;i<cuts.length();i++){
                JSONObject c=cuts.getJSONObject(i);
                if(offlineOnly && !c.getBoolean("own")) throw new IOException();
                String id=field(c,"id");
                File file=sources.get(id);
                if(file==null){
                    if(cached(c)) file=cache(c);
                    else {
                        status="Downloading clip "+(i+1)+" of "+cuts.length();
                        failure="Download interrupted. Check Wi-Fi, storage and original sharing.";
                        file=new File(folder,id+".mp4");
                        download(c,file);
                    }
                    sources.put(id,file);
                }
                MediaItem item=new MediaItem.Builder().setUri(Uri.fromFile(file))
                    .setClippingConfiguration(new MediaItem.ClippingConfiguration.Builder()
                    .setStartPositionMs(c.getLong("from")).setEndPositionMs(c.getLong("to")).build()).build();
                EditedMediaItem.Builder edit=new EditedMediaItem.Builder(item).setRemoveAudio(c.getBoolean("muted"))
                    .setEffects(new Effects(Collections.emptyList(),Collections.singletonList(
                        Presentation.createForWidthAndHeight(1080,1920,Presentation.LAYOUT_SCALE_TO_FIT))));
                edits.add(edit.build());
            }
            verify();
            if(offlineOnly) {
                status="Saving offline originals…";
                failure="Couldn’t keep originals. Check internal storage.";
                saveLibrary(sources);
                saved=true;
                return;
            }
            failure="Media3 couldn't render this selection. Try SDR or the server.";
            status="Rendering on phone…";
            File output=new File(folder,"output-"+UUID.randomUUID()+".mp4");
            boolean includeAudio=audio;
            main.post(()->render(edits,output,includeAudio));
            if(!done.get() || cancelled) throw new IOException();
            if (cancelled) throw new InterruptedIOException();
            status="Saving MP4…";
            failure="Couldn’t save the MP4. Check destination space and access.";
            save(output);
            saved=true;
            if(keep && !cancelled) {
                try { saveLibrary(sources); }
                catch(Exception e){ retentionFailed=true; }
            }
            if(call.getBoolean("backup",false) && !cancelled){
                status="Uploading private copy…";
                backup(output);
                uploaded=true;
            }
        } catch(Exception ex) {
            if(!saved) failure=cancelled ? "Mash cancelled." : failure;
        } finally {
            if(folder!=null) erase(folder);
            if(saved){
                JSObject result=new JSObject();
                result.put("uploaded",uploaded);
                result.put("retentionFailed",retentionFailed);
                call.resolve(result);
            } else call.reject(failure);
        }
    }
}
