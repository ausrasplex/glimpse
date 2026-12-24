package app.glimpse.mobile;

import android.app.Activity;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.net.Uri;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.*;
import android.widget.*;
import androidx.core.content.FileProvider;
import androidx.media3.common.*;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.ui.PlayerView;
import androidx.media3.transformer.*;
import java.io.File;
import java.util.ArrayList;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;

/** Foreground, non-destructive cut review. Network access uses the app's file key only. */
public final class SequenceActivity extends Activity {
    private static final int GOLD = 0xffe8a33d, DARK = 0xff121212, WHITE = 0xfff2efe9;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ArrayList<MediaItem> items = new ArrayList<>();
    private final ArrayList<Boolean> original = new ArrayList<>(), muted = new ArrayList<>();
    private PlayerView surface;
    private TextView status, detail, play, sound, export, previous, next;
    private ExoPlayer player;
    private Transformer renderer;
    private File output;
    private int index;
    private long position;
    private int generation;
    private boolean shared, offline;
    private boolean playing = true, failed, ready, started;
    private Uri base;
    private String key;

    private int dp(int n) { return Math.round(getResources().getDisplayMetrics().density * n); }
    private LinearLayout row(LinearLayout parent) {
        LinearLayout r = new LinearLayout(this);
        r.setGravity(Gravity.CENTER);
        parent.addView(r, -1, -2);
        return r;
    }
    private TextView label(LinearLayout parent, String text, int size, int color) {
        TextView t = new TextView(this);
        t.setText(text); t.setTextSize(size); t.setTextColor(color);
        t.setGravity(Gravity.CENTER); t.setPadding(dp(4), dp(6), dp(4), dp(6));
        parent.addView(t, -1, -2);
        return t;
    }
    private TextView button(LinearLayout parent, String text, boolean accent, Runnable action) {
        TextView t = label(parent, text, 15, accent ? DARK : WHITE);
        t.setTypeface(null, android.graphics.Typeface.BOLD);
        GradientDrawable shape = new GradientDrawable();
        shape.setCornerRadius(dp(14)); shape.setColor(accent ? GOLD : 0xff201e1c);
        if (!accent) shape.setStroke(dp(1), 0xff393633);
        t.setBackground(shape);
        LinearLayout.LayoutParams p = new LinearLayout.LayoutParams(0, dp(48), 1);
        p.setMargins(dp(3),dp(4),dp(3),dp(4)); t.setLayoutParams(p);
        t.setFocusable(true); t.setOnClickListener(v -> action.run());
        return t;
    }
    private void enable(TextView t, boolean on) { t.setEnabled(on); t.setAlpha(on ? 1f : .38f); }

    @Override protected void onCreate(Bundle saved) {
        super.onCreate(saved);
        try {
            String tag=getIntent().getStringExtra("offlineTag");
            offline=tag!=null;
            if(offline && !tag.matches("[a-zA-Z0-9_-]{43}")) throw new IllegalArgumentException();
            base = offline ? Uri.EMPTY : Uri.parse(getIntent().getStringExtra("server"));
            key = getIntent().getStringExtra("key");
            JSONArray list = new JSONArray(getIntent().getStringExtra("cuts"));
            for (int i=0; i<list.length(); i++) {
                JSONObject c = list.getJSONObject(i);
                String id = c.getString("id");
                long from = c.getLong("from"), to = c.getLong("to");
                if (!id.matches("[a-zA-Z0-9_-]+") || from < 0 || to <= from) throw new IllegalArgumentException();
                original.add(c.getBoolean("original")); muted.add(c.getBoolean("muted"));
                String entry = c.optString("sharedEntry", "");
                Uri uri = offline ? Uri.fromFile(new File(getNoBackupFilesDir(),"mash-library/"+tag+"/"+id+".mp4"))
                    : source(id, original.get(i));
                if (!offline && !entry.isEmpty()) {
                    if (!entry.matches("[a-zA-Z0-9_-]+")) throw new IllegalArgumentException();
                    shared = true;
                    uri = base.buildUpon().appendPath("api").appendPath("files").appendPath("entry")
                        .appendPath(entry).appendPath("source").appendPath(id).appendQueryParameter("k",key).build();
                }
                items.add(new MediaItem.Builder().setMediaId(id).setUri(uri)
                    .setClippingConfiguration(new MediaItem.ClippingConfiguration.Builder()
                        .setStartPositionMs(from).setEndPositionMs(to).build()).build());
            }
        } catch (Exception invalid) { finish(); return; }
        if (saved != null) {
            index = saved.getInt("index"); position = saved.getLong("position");
            playing = saved.getBoolean("playing");
        }
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL); root.setBackgroundColor(DARK);
        root.setOnApplyWindowInsetsListener((v,i) -> {
            v.setPadding(dp(16)+i.getSystemWindowInsetLeft(),dp(4)+i.getSystemWindowInsetTop(),
                dp(16)+i.getSystemWindowInsetRight(),dp(8)+i.getSystemWindowInsetBottom()); return i;
        });
        LinearLayout header = row(root);
        TextView close = button(header,"×",false,this::finish);
        close.setTextSize(24); close.setContentDescription("Close preview");
        close.setLayoutParams(new LinearLayout.LayoutParams(dp(44),dp(44)));
        TextView title = label(header,"  Preview moments",19,WHITE);
        title.setGravity(Gravity.START|Gravity.CENTER_VERTICAL);
        title.setTypeface(null,android.graphics.Typeface.BOLD);
        title.setLayoutParams(new LinearLayout.LayoutParams(0,-2,1));
        status = label(root,"Opening…",14,GOLD);
        surface = new PlayerView(this);
        surface.setUseController(false);
        surface.setShowBuffering(PlayerView.SHOW_BUFFERING_WHEN_PLAYING);
        surface.setOnClickListener(v -> toggle());
        root.addView(surface,new LinearLayout.LayoutParams(-1,0,1));
        detail = label(root,"",13,0xffbcb6af);
        LinearLayout controls = row(root);
        previous = button(controls,"‹",false,() -> jump(-1));
        previous.setContentDescription("Previous clip"); previous.setTextSize(24);
        play = button(controls,"Pause",false,this::toggle);
        sound = button(controls,"Mute",false,() -> { muted.set(index,!muted.get(index)); update(); });
        next = button(controls,"›",false,() -> jump(1));
        next.setContentDescription("Next clip"); next.setTextSize(24);
        export = button(row(root),"Render silent test",true,this::exportAction);
        setContentView(root);
    }

    private Uri source(String id, boolean own) {
        return base.buildUpon().appendPath("api").appendPath("files").appendPath("media")
            .appendPath(id).appendPath(own ? "original" : "playback").appendQueryParameter("k",key).build();
    }
    private void jump(int delta) {
        if (renderer != null || index+delta<0 || index+delta>=items.size()) return;
        index+=delta; position=0; playing=true; open();
    }
    private void toggle() {
        if (renderer != null) return;
        if (failed) { playing=true; position=0; open(); return; }
        playing=!playing;
        if (player!=null) player.setPlayWhenReady(playing);
        update();
    }
    private void update() {
        if (renderer!=null) return;
        boolean own=original.get(index);
        status.setText((index+1)+" of "+items.size()+"   ·   "+(own ? "Original" : "Playback copy"));
        play.setText(failed ? "Retry" : playing ? "Pause" : "Play");
        sound.setText(muted.get(index) ? "Unmute" : "Mute");
        if (player!=null) player.setVolume(muted.get(index) ? 0 : 1);
        enable(previous,index>0); enable(next,index+1<items.size());
        enable(play,true); enable(sound,true);
        export.setVisibility(offline || shared || original.contains(false) ? View.GONE : View.VISIBLE);
        export.setText(ready ? "Share silent test" : "Render silent test");
    }
    private final Runnable timeout = () -> fallback();
    private void fallback() {
        if (player==null) return;
        if (!offline && original.get(index)) {
            original.set(index,false);
            MediaItem item=items.get(index);
            items.set(index,item.buildUpon().setUri(source(item.mediaId,false)).build());
            position=0; open();
        } else {
            release(); failed=true; update(); detail.setText("Can’t play this clip. Retry or skip ahead.");
        }
    }
    private void open() {
        release();
        if (!started || renderer!=null || items.isEmpty()) return;
        failed=false;
        ExoPlayer p=new ExoPlayer.Builder(this).build();
        player=p; surface.setPlayer(p);
        p.setAudioAttributes(AudioAttributes.DEFAULT,true);
        p.setHandleAudioBecomingNoisy(true);
        p.addListener(new Player.Listener() {
            @Override public void onPlayerError(PlaybackException error) { if (player==p) fallback(); }
            @Override public void onPlaybackStateChanged(int state) {
                if (player!=p) return;
                main.removeCallbacks(timeout);
                if (state==Player.STATE_BUFFERING) main.postDelayed(timeout,15000);
                if (state==Player.STATE_ENDED) {
                    position=0; index=(index+1)%items.size();
                    playing=index!=0 || items.size()==1;
                    open();
                }
            }
            @Override public void onPlayWhenReadyChanged(boolean value,int reason) {
                if (player==p) { playing=value; update(); }
            }
            @Override public void onRenderedFirstFrame() {
                if (player!=p) return;
                Format f=p.getVideoFormat();
                ColorInfo color=f==null ? null : f.colorInfo;
                int tr=color==null ? -1 : color.colorTransfer;
                String tag=tr==C.COLOR_TRANSFER_HLG ? "HLG" : tr==C.COLOR_TRANSFER_ST2084 ? "PQ" :
                    tr==C.COLOR_TRANSFER_SDR ? "SDR" : "Colour unknown";
                detail.setText(f==null ? tag : f.width+" × "+f.height+"   ·   "+tag+" source");
            }
        });
        detail.setText("Opening…"); update();
        p.setMediaItem(items.get(index),position); p.prepare(); p.setPlayWhenReady(playing);
    }
    private void release() {
        main.removeCallbacks(timeout);
        if (player!=null) { ExoPlayer old=player; player=null; surface.setPlayer(null); old.release(); }
    }
    @Override protected void onStart() { super.onStart(); started=true; open(); }
    @Override protected void onStop() {
        started=false;
        if (player!=null) position=player.getCurrentPosition();
        release(); cancel(); super.onStop();
    }
    @Override protected void onSaveInstanceState(Bundle state) {
        state.putInt("index",index); state.putBoolean("playing",playing);
        state.putLong("position",player==null ? position : player.getCurrentPosition());
        super.onSaveInstanceState(state);
    }

    private void cancel() {
        if (renderer==null) return;
        generation++; Transformer old=renderer; renderer=null; old.cancel();
        if (output!=null) output.delete();
    }
    private void exportAction() {
        if (renderer!=null) { cancel(); open(); return; }
        if (ready) {
            try {
                Uri uri=FileProvider.getUriForFile(this,getPackageName()+".fileprovider",output);
                Intent send=new Intent(Intent.ACTION_SEND).setType("video/mp4")
                    .putExtra(Intent.EXTRA_STREAM,uri).addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION);
                startActivity(Intent.createChooser(send,"Share silent test"));
            } catch (RuntimeException e) { detail.setText("Can’t share this test. Try rendering again."); ready=false; update(); }
            return;
        }
        if (shared || original.contains(false)) return;
        playing=false; release();
        try {
            File folder=new File(getCacheDir(),"moment-exports");
            if (!folder.isDirectory() && !folder.mkdirs()) throw new IllegalStateException();
            output=new File(folder,UUID.randomUUID()+".mp4");
            ArrayList<EditedMediaItem> clips=new ArrayList<>();
            for (MediaItem item:items) clips.add(new EditedMediaItem.Builder(item).setRemoveAudio(true).build());
            Composition composition=new Composition.Builder(new EditedMediaItemSequence.Builder(clips).build()).build();
            final int request=++generation;
            renderer=new Transformer.Builder(this).addListener(new Transformer.Listener() {
                @Override public void onCompleted(Composition c,ExportResult result) {
                    if (request!=generation || renderer==null) return;
                    renderer=null;
                    ready=result.videoFrameCount>0 && output.length()>0;
                    if (!ready) output.delete();
                    open();
                    detail.setText(ready ? "Silent MP4 ready" : "No frames exported. Try the server.");
                }
                @Override public void onError(Composition c,ExportResult r,ExportException e) {
                    if (request!=generation || renderer==null) return;
                    renderer=null; output.delete(); open(); detail.setText("Render failed. Try the server.");
                }
            }).build();
            for (TextView v:new TextView[]{previous,next,play,sound}) enable(v,false);
            export.setText("Cancel render"); status.setText("Rendering on phone…");
            detail.setText("Keep Glimpse open. Leaving cancels the test.");
            renderer.start(composition,output.getAbsolutePath());
        } catch (RuntimeException error) { cancel(); open(); detail.setText("Can’t render these clips. Try the server."); }
    }
}
