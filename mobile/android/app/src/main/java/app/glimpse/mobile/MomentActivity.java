package app.glimpse.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.*;
import android.widget.*;
import androidx.media3.common.*;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.ui.PlayerView;
import java.util.Locale;

/** Local playback only. Returning a selection lets the existing capture flow own the upload. */
public final class MomentActivity extends Activity {
    private static final int GOLD = 0xffe8a33d, DARK = 0xff121212;
    private final Handler main = new Handler(Looper.getMainLooper());
    private ExoPlayer player;
    private PlayerView preview;
    private LinearLayout controls;
    private MomentStrip strip;
    private TrimRange range;
    private SeekBar overview;
    private TextView times;
    private Button length, next, play, sound;
    private boolean muted, paused, dragging, rendered;
    private int start, size;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        Bundle args = state == null ? getIntent().getExtras() : state;
        start = args.getInt("start", -1);
        size = args.getInt("length", 10);
        muted = args.getBoolean("muted");
        paused = args.getBoolean("paused");
    }

    private void remember(Bundle state) {
        state.putInt("start", range == null ? start : range.start);
        state.putInt("length", range == null ? size : range.length);
        state.putBoolean("muted", muted);
        state.putBoolean("paused", paused);
    }

    @Override protected void onSaveInstanceState(Bundle state) {
        super.onSaveInstanceState(state);
        remember(state);
    }

    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }
    private LinearLayout row(LinearLayout parent) {
        LinearLayout line = new LinearLayout(this);
        line.setGravity(Gravity.CENTER_VERTICAL);
        parent.addView(line, -1, -2);
        return line;
    }

    private void wide(LinearLayout parent, View view, int height) {
        parent.addView(view, new LinearLayout.LayoutParams(0, dp(height), 1));
    }

    private Button button(LinearLayout parent, String label, Runnable click) {
        Button b = new Button(this);
        b.setText(label);
        b.setAllCaps(false);
        b.setTextSize(14);
        b.setPadding(0,0,0,0);
        b.setTextColor(Color.WHITE);
        b.setOnClickListener(v -> click.run());
        if (parent != null) wide(parent, b, 48);
        return b;
    }

    private void layoutEditor() {
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        scroll.setBackgroundColor(DARK);
        scroll.setOnApplyWindowInsetsListener((v, i) -> {
            v.setPadding(i.getSystemWindowInsetLeft(), i.getSystemWindowInsetTop(),
                i.getSystemWindowInsetRight(), i.getSystemWindowInsetBottom());
            return i;
        });
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(12),dp(4),dp(12),dp(8));
        scroll.addView(root, -1, -2);
        LinearLayout header = row(root);
        TextView title = new TextView(this);
        title.setText("Pick the moment");
        title.setTextSize(20);
        title.setGravity(Gravity.CENTER_VERTICAL);
        title.setTextColor(Color.WHITE);
        wide(header, title, 52);
        header.addView(button(null, "Cancel", this::finish), dp(76), dp(48));

        preview = new PlayerView(this);
        preview.setUseController(false);
        preview.setMinimumHeight(dp(150));
        preview.setBackgroundColor(Color.BLACK);
        root.addView(preview, new LinearLayout.LayoutParams(-1, dp(150), 1));
        LinearLayout actions = row(root);
        play = button(actions, paused ? "Play" : "Pause", () -> {
            paused = !paused;
            play.setText(paused ? "Play" : "Pause");
            player.setPlayWhenReady(!paused && !dragging);
        });
        sound = button(actions, muted ? "Unmute" : "Mute", () -> {
            muted = !muted;
            sound.setText(muted ? "Unmute" : "Mute");
            player.setVolume(muted ? 0 : 1);
        });
        button(actions, "Standard editor", () -> complete(true));
        times = new TextView(this);
        times.setGravity(Gravity.CENTER);
        times.setText("Opening video…");
        times.setTextColor(Color.WHITE);
        root.addView(times, -1, dp(32));
        controls = new LinearLayout(this);
        controls.setOrientation(LinearLayout.VERTICAL);
        root.addView(controls, -1, -2);
        setContentView(scroll);
    }

    @Override protected void onStart() {
        super.onStart();
        rendered = dragging = false;
        layoutEditor();
        player = new ExoPlayer.Builder(this).build();
        preview.setPlayer(player);
        player.setAudioAttributes(AudioAttributes.DEFAULT, true);
        player.setVolume(muted ? 0 : 1);
        player.addListener(new Player.Listener() {
            @Override public void onPlayerError(PlaybackException error) { fallback(); }
            @Override public void onRenderedFirstFrame() {
                rendered = true;
                if (next != null) next.setEnabled(true);
            }
            @Override public void onPlaybackStateChanged(int state) {
                if (state != Player.STATE_READY || range != null || player == null) return;
                long duration = player.getDuration();
                if (duration < 500) { fallback(); return; }
                range = new TrimRange(duration, getIntent().getIntExtra("maximum", 100), start, size);
                addControls();
                scrub(range.start, false);
                main.post(clock);
            }
        });
        player.setMediaItem(MediaItem.fromUri(getIntent().getData()));
        player.prepare();
        main.postDelayed(() -> { if (!rendered || range == null) fallback(); }, 12000);
    }

    private void addControls() {
        LinearLayout line = row(controls);
        Button earlier = button(null, "‹", () -> move(-1));
        earlier.setContentDescription("Move 0.1 seconds earlier");
        line.addView(earlier, dp(48), dp(64));
        strip = new MomentStrip(this, getIntent().getData(), range, this::scrub);
        wide(line, strip, 64);
        Button later = button(null, "›", () -> move(1));
        later.setContentDescription("Move 0.1 seconds later");
        line.addView(later, dp(48), dp(64));
        overview = new SeekBar(this);
        overview.setContentDescription("Jump through video");
        controls.addView(overview, -1, dp(44));
        overview.setOnSeekBarChangeListener(new SeekBar.OnSeekBarChangeListener() {
            public void onStartTrackingTouch(SeekBar bar) { strip.stop(); scrub(range.start, true); }
            public void onProgressChanged(SeekBar bar, int value, boolean user) {
                if (user) scrub(value, bar.isPressed() || dragging);
            }
            public void onStopTrackingTouch(SeekBar bar) { scrub(bar.getProgress(), false); }
        });
        LinearLayout adjust = row(controls);
        button(adjust, "− 0.1s", () -> resize(range.length - 1));
        length = button(adjust, "Length", this::customLength);
        length.setTextColor(GOLD);
        button(adjust, "+ 0.1s", () -> resize(range.length + 1));
        LinearLayout quick = row(controls);
        for (int n : new int[]{10,15,20,25}) {
            button(quick, seconds(n), () -> resize(n)).setEnabled(n <= range.limit);
        }
        next = button(null, "Next · note & mood", () -> complete(false));
        GradientDrawable background = new GradientDrawable();
        background.setColor(GOLD);
        background.setCornerRadius(dp(16));
        next.setBackground(background);
        next.setTextColor(DARK);
        next.setEnabled(rendered);
        controls.addView(next, -1, dp(50));
    }

    private void customLength() {
        strip.stop();
        EditText input = new EditText(this);
        input.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_DECIMAL);
        input.setText(String.valueOf(range.length / 10.0));
        input.selectAll();
        new AlertDialog.Builder(this).setTitle("Seconds · 0.5 to " + seconds(range.limit))
            .setView(input).setNegativeButton("Cancel", null)
            .setPositiveButton("Apply", (dialog, which) -> {
                try {
                    float value = Float.parseFloat(input.getText().toString().replace(',', '.'));
                    if (range != null) resize(Math.round(value * 10));
                } catch (NumberFormatException ignored) {}
            }).show();
    }

    private static String seconds(int n) { return (n / 10) + "." + (n % 10) + "s"; }
    private static String time(int n) {
        return String.format(Locale.US, "%d:%02d.%d", n / 600, n / 10 % 60, n % 10);
    }
    private void move(int delta) { strip.stop(); scrub(range.start + delta, false); }
    private void resize(int n) { strip.stop(); range.resize(n); scrub(range.start, false); }

    private void scrub(int value, boolean moving) {
        if (player == null || range == null) return;
        dragging = moving;
        range.move(value);
        player.setPlayWhenReady(!paused && !moving);
        player.seekTo(range.startMs());
        strip.clock(range.startMs());
        times.setText(time(range.start) + " – " + time(range.end()) + "   /   " + time(range.duration));
        overview.setMax(range.duration - range.length);
        overview.setProgress(range.start);
        length.setText(seconds(range.length));
    }

    private final Runnable clock = new Runnable() {
        @Override public void run() {
            if (player == null || range == null) return;
            if (!dragging && !paused) {
                long now = player.getCurrentPosition();
                if (now >= range.endMs() || player.getPlaybackState() == Player.STATE_ENDED)
                    player.seekTo(range.startMs());
                strip.clock(player.getCurrentPosition());
            }
            main.postDelayed(this, paused || dragging ? 100 : 25);
        }
    };

    private void fallback() {
        if (player == null || isFinishing()) return;
        Toast.makeText(this, "Opening the standard editor for this video", Toast.LENGTH_SHORT).show();
        complete(true);
    }

    private void complete(boolean standard) {
        if (isFinishing()) return;
        Bundle data = new Bundle();
        remember(data);
        data.putBoolean("standard", standard);
        if (range != null) data.putInt("duration", range.duration);
        setResult(RESULT_OK, new Intent().putExtras(data));
        finish();
    }

    @Override protected void onStop() {
        main.removeCallbacksAndMessages(null);
        if (strip != null) { strip.close(); strip = null; }
        if (range != null) { start = range.start; size = range.length; range = null; }
        next = null;
        preview.setPlayer(null);
        player.release();
        player = null;
        super.onStop();
    }
}
