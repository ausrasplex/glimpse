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
    private static final int[] PRESETS = {10, 15, 20, 25};
    private final Button[] presets = new Button[PRESETS.length];
    private TextView times;
    private Button length, next, play, sound, earlier, later, shorter, longer;
    private boolean muted, paused, dragging, rendered;
    private int start, size;
    private boolean clipOnly;
    private ClipExport export;
    private AlertDialog progress;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        Bundle args = state == null ? getIntent().getExtras() : state;
        start = args.getInt("start", -1);
        size = args.getInt("length", 10);
        muted = args.getBoolean("muted");
        paused = args.getBoolean("paused");
        clipOnly = args.getBoolean("clipOnly");
    }

    private void remember(Bundle state) {
        state.putInt("start", range == null ? start : range.start);
        state.putInt("length", range == null ? size : range.length);
        state.putBoolean("muted", muted);
        state.putBoolean("paused", paused);
        state.putBoolean("clipOnly", clipOnly);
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
        // Existing uploads can be adjusted, but their source cannot be replaced here.
        if (getIntent().getIntExtra("start", -1) < 0) {
            CheckBox mode = new CheckBox(this);
            mode.setText("Upload selected clip only");
            mode.setChecked(clipOnly);
            mode.setTextColor(Color.WHITE);
            mode.setOnCheckedChangeListener((button, checked) -> clipOnly = checked);
            root.addView(mode, -1, dp(44));
        }
        times = new TextView(this);
        times.setGravity(Gravity.CENTER);
        times.setText("Opening video…");
        times.setTextColor(Color.WHITE);
        LinearLayout timing = row(root);
        earlier = step(timing, "‹", "Move 0.1 seconds earlier", () -> move(-1), 44);
        times.setTextSize(13);
        wide(timing, times, 44);
        later = step(timing, "›", "Move 0.1 seconds later", () -> move(1), 44);
        length = button(null, "", this::customLength);
        length.setVisibility(View.INVISIBLE);
        length.setBackgroundColor(Color.TRANSPARENT);
        length.setTextColor(GOLD);
        timing.addView(length, dp(76), dp(44));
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
        main.postDelayed(() -> { if (export == null && (!rendered || range == null)) fallback(); }, 12000);
    }

    private Button step(LinearLayout parent, String label, String description, Runnable click, int height) {
        Button b = button(null, label, click);
        b.setContentDescription(description);
        b.setTextSize(24);
        b.setBackgroundColor(height == 64 ? 0xff262421 : Color.TRANSPARENT);
        b.setEnabled(false);
        parent.addView(b, dp(44), dp(height));
        return b;
    }

    private void enabled(Button b, boolean active) {
        b.setEnabled(active);
        b.setAlpha(active ? 1f : .35f);
    }

    private void addControls() {
        LinearLayout line = row(controls);
        shorter = step(line, "−", "Shorten clip by 0.1 seconds", () -> resize(range.length - 1), 64);
        strip = new MomentStrip(this, getIntent().getData(), range, this::scrub);
        wide(line, strip, 64);
        longer = step(line, "+", "Lengthen clip by 0.1 seconds", () -> resize(range.length + 1), 64);
        length.setVisibility(View.VISIBLE);
        controls.setPadding(dp(8), 0, dp(8), 0);
        LinearLayout labels = row(controls);
        labels.setPadding(0, dp(16), 0, dp(8));
        TextView heading = caption("QUICK LENGTH", 11);
        heading.setTypeface(null, android.graphics.Typeface.BOLD);
        heading.setLetterSpacing(.05f);
        labels.addView(heading);
        TextView hint = caption("Keeps your start, moves the end", 12);
        hint.setGravity(Gravity.END);
        labels.addView(hint, new LinearLayout.LayoutParams(0, -2, 1));

        LinearLayout quick = row(controls);
        for (int i = 0; i < PRESETS.length; i++) {
            int n = PRESETS[i];
            Button preset = button(null, n % 10 == 0 ? n / 10 + "s" : seconds(n), () -> resize(n));
            presets[i] = preset;
            preset.setEnabled(n <= range.limit);
            preset.setAlpha(preset.isEnabled() ? 1f : .4f);
            preset.setTextSize(13);
            preset.setTypeface(null, android.graphics.Typeface.BOLD);
            LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(0, dp(40), 1);
            if (i > 0) params.setMarginStart(dp(6));
            quick.addView(preset, params);
        }
        TextView help = caption("Swipe to move · − and + adjust length by 0.1s", 12);
        help.setPadding(0, dp(10), 0, dp(16));
        controls.addView(help, -1, -2);
        next = button(null, "Next: note & mood", () -> complete(false));
        next.setBackground(rounded(GOLD, 14));
        next.setTextColor(DARK);
        next.setTextSize(15);
        next.setTypeface(null, android.graphics.Typeface.BOLD);
        next.setEnabled(rendered);
        controls.addView(next, -1, dp(48));
        Button change = button(null, "Choose a different video", this::finish);
        change.setBackgroundColor(Color.TRANSPARENT);
        change.setTextColor(0xffe0786e);
        change.setTextSize(13);
        controls.addView(change, -1, dp(48));
        updateLength();
    }

    private TextView caption(String text, int size) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextSize(size);
        view.setTextColor(0xff9b958c);
        return view;
    }

    private GradientDrawable rounded(int color, int radius) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(radius));
        return shape;
    }

    private void updateLength() {
        enabled(shorter, range.length > 5);
        enabled(longer, range.length < range.limit);
        length.setText(seconds(range.length));
        length.setContentDescription("Set custom length, " + seconds(range.length));
        for (int i = 0; i < presets.length; i++) {
            boolean selected = range.length == PRESETS[i];
            GradientDrawable shape = rounded(selected ? 0x24e8a33d : 0xff1c1b19, 10);
            shape.setStroke(dp(1), selected ? GOLD : 0xff2e2c29);
            presets[i].setBackground(shape);
            presets[i].setSelected(selected);
            presets[i].setTextColor(selected ? 0xfff2efe9 : 0xff9b958c);
        }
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
    private void resize(int n) { strip.stop(); range.resize(n); updateLength(); scrub(range.start, false); }

    private void scrub(int value, boolean moving) {
        if (player == null || range == null) return;
        dragging = moving;
        range.move(value);
        player.setPlayWhenReady(!paused && !moving);
        player.seekTo(range.startMs());
        strip.clock(range.startMs());
        enabled(earlier, range.start > 0);
        enabled(later, range.end() < range.duration);
        times.setText(time(range.start) + " – " + time(range.end()) + "\n" + time(range.duration) + " total");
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
        if (player == null || isFinishing() || export != null) return;
        if (clipOnly) {
            Toast.makeText(this, "Preview failed. Nothing was uploaded.", Toast.LENGTH_LONG).show();
            finish();
            return;
        }
        Toast.makeText(this, "Opening the standard editor for this video", Toast.LENGTH_SHORT).show();
        complete(true);
    }

    private void complete(boolean standard) {
        if (isFinishing() || export != null) return;
        if (clipOnly) {
            if (standard) {
                Toast.makeText(this, "Switch off clip-only upload to use the standard editor.", Toast.LENGTH_LONG).show();
                return;
            }
            strip.stop();
            new AlertDialog.Builder(this).setTitle("Upload just " + seconds(range.length) + "?")
                .setMessage("The original stays on your phone. Future edits in Glimpse will be limited to this clip."
                    + (muted ? " The exported clip will have no audio." : ""))
                .setNegativeButton("Back", null)
                .setPositiveButton("Export clip", (dialog, which) -> exportClip()).show();
            return;
        }
        Bundle data = new Bundle();
        remember(data);
        data.putBoolean("standard", standard);
        if (range != null) data.putInt("duration", range.duration);
        setResult(RESULT_OK, new Intent().putExtras(data));
        finish();
    }

    private void exportClip() {
        if (range == null || export != null || isFinishing()) return;
        export = new ClipExport();
        paused = true;
        play.setText("Play");
        player.pause();
        player.stop();
        progress = new AlertDialog.Builder(this)
            .setTitle("Exporting " + seconds(range.length))
            .setMessage("Keep Glimpse open while your phone prepares the clip.")
            .setCancelable(false)
            .setNegativeButton("Cancel", (dialog, which) -> abortExport(false)).show();
        export.start(getApplicationContext(), getIntent().getData(), range, muted, new ClipExport.Callback() {
            @Override public void ready(android.net.Uri uri, long bytes) {
                export = null;
                progress.dismiss();
                progress = null;
                Intent data = new Intent().putExtra("clipOnly", true)
                    .putExtra("clipUri", uri.toString()).putExtra("clipBytes", bytes)
                    .putExtra("start", 0).putExtra("length", range.length)
                    .putExtra("duration", range.length).putExtra("muted", muted);
                setResult(RESULT_OK, data);
                finish();
            }
            @Override public void failed() { abortExport(true); }
        });
    }

    private void abortExport(boolean failed) {
        if (export == null) return;
        export.cancel();
        export = null;
        progress.dismiss();
        progress = null;
        if (failed) Toast.makeText(this, "Couldn’t export this clip. Nothing was uploaded.", Toast.LENGTH_LONG).show();
        player.seekTo(range.startMs());
        player.prepare();
    }

    @Override protected void onStop() {
        if (export != null) {
            export.cancel();
            export = null;
            progress.dismiss();
            progress = null;
            Toast.makeText(this, "Export interrupted. Choose Next to retry.", Toast.LENGTH_SHORT).show();
        }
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
