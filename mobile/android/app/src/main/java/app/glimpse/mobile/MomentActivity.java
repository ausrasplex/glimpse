package app.glimpse.mobile;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Canvas;
import android.graphics.Color;
import android.graphics.Paint;
import android.graphics.Path;
import android.graphics.Typeface;
import android.graphics.drawable.*;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.text.TextUtils;
import android.view.*;
import android.widget.*;
import androidx.media3.common.*;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.ui.AspectRatioFrameLayout;
import androidx.media3.ui.PlayerView;
import android.os.SystemClock;

/** Local playback only. Returning a selection lets the existing capture flow own the upload. */
public final class MomentActivity extends Activity {
    private static final int GOLD = 0xffe8a33d, DARK = 0xff121212,
        FG = 0xfff2efe9, SURFACE = 0xff1c1b19, LINE = 0xff2e2c29, MUTED = 0xff9b958c, FAINT = 0xff716c64;
    private final Handler main = new Handler(Looper.getMainLooper());
    private ExoPlayer player;
    private PlayerView preview;
    private LinearLayout controls;
    private MomentStrip strip;
    private TrimRange range;
    private static final int[] PRESETS = {10, 15, 20, 25};
    private final Button[] presets = new Button[PRESETS.length];
    private View dateOverlay;
    private int dateChoice;
    private boolean silentPreview, retried;
    private volatile long lastFrame;
    private long lastProgress, lastPosition;
    private Button length, next, earlier, later;
    private ImageButton play, sound;
    private TextView status, startTime, filmed;
    private FrameLayout stage;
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
        dateChoice = args.getInt("dateChoice", 0);
    }

    private void remember(Bundle state) {
        state.putInt("start", range == null ? start : range.start);
        state.putInt("length", range == null ? size : range.length);
        state.putBoolean("muted", muted);
        state.putBoolean("paused", paused);
        state.putBoolean("clipOnly", clipOnly);
        state.putInt("dateChoice", dateChoice);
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
        b.setTextSize(13);
        b.setTypeface(null, Typeface.BOLD);
        b.setPadding(0,0,0,0);
        b.setMinWidth(0);
        b.setMinimumWidth(0);
        b.setMinHeight(0);
        b.setMinimumHeight(0);
        b.setStateListAnimator(null);
        b.setTextColor(FG);
        b.setOnClickListener(v -> click.run());
        if (parent != null) wide(parent, b, 40);
        return b;
    }

    /** A round icon with at least a 48dp touch area around the visible circle. */
    private ImageButton round(int icon, String label, int color, int circle, int glyph, Runnable click) {
        ImageButton b = new ImageButton(this);
        int touch = Math.max(48, circle), inset = dp(touch - circle) / 2;
        b.setBackground(new InsetDrawable(ripple(rounded(color, circle / 2), circle / 2), inset));
        b.setImageResource(icon);
        b.setScaleType(ImageView.ScaleType.FIT_CENTER);
        int pad = dp(touch - glyph) / 2;
        b.setPadding(pad, pad, pad, pad);
        b.setContentDescription(label);
        b.setStateListAnimator(null);
        b.setOnClickListener(v -> click.run());
        return b;
    }

    private Drawable ripple(Drawable shape, int radius) {
        return new RippleDrawable(ColorStateList.valueOf(0x33ffffff), shape, rounded(Color.WHITE, radius));
    }

    private FrameLayout.LayoutParams at(int width, int height, int gravity, int margin) {
        FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(width, height, gravity);
        params.setMargins(margin, margin, margin, margin);
        return params;
    }

    private void layoutEditor() {
        LinearLayout screen = new LinearLayout(this);
        screen.setOrientation(LinearLayout.VERTICAL);
        screen.setBackgroundColor(DARK);
        screen.setOnApplyWindowInsetsListener((v, i) -> {
            v.setPadding(i.getSystemWindowInsetLeft(), i.getSystemWindowInsetTop(),
                i.getSystemWindowInsetRight(), i.getSystemWindowInsetBottom());
            return i;
        });
        if (Build.VERSION.SDK_INT >= 29) getWindow().setNavigationBarContrastEnforced(false);

        LinearLayout header = row(screen);
        header.setPadding(dp(14), dp(14), dp(20), dp(6));
        header.addView(round(R.drawable.ic_close, "Cancel new entry", SURFACE, 36, 17, this::finish), dp(48), dp(48));
        LinearLayout titles = new LinearLayout(this);
        titles.setOrientation(LinearLayout.VERTICAL);
        TextView title = caption("Pick the moment", 18);
        title.setTypeface(null, Typeface.BOLD);
        title.setTextColor(FG);
        title.setSingleLine();
        title.setEllipsize(TextUtils.TruncateAt.END);
        titles.addView(title);
        titles.addView(caption("New entry · Step 1 of 2", 12));
        LinearLayout.LayoutParams grow = new LinearLayout.LayoutParams(0, -2, 1);
        grow.setMargins(dp(8), 0, dp(8), 0);
        header.addView(titles, grow);
        Button standard = button(null, "Standard editor", () -> complete(true));
        standard.setTextSize(12.5f);
        standard.setPadding(dp(12), 0, dp(12), 0);
        standard.setBackground(ripple(outlined(0xff262421, LINE, 10), 10));
        header.addView(standard, -2, dp(36));

        LinearLayout steps = row(screen);
        steps.setPadding(dp(20), dp(2), dp(20), dp(4));
        for (int i = 0; i < 2; i++) {
            View bar = new View(this);
            bar.setBackground(rounded(i == 0 ? GOLD : 0xff2a2825, 2));
            LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(0, dp(4), 1);
            if (i > 0) params.setMarginStart(dp(6));
            steps.addView(bar, params);
        }

        ScrollView scroll = new ScrollView(this);
        scroll.setVerticalScrollBarEnabled(false);
        screen.addView(scroll, new LinearLayout.LayoutParams(-1, 0, 1));
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(0, dp(20), 0, dp(4));
        scroll.addView(root, -1, -2);

        FrameLayout area = new FrameLayout(this);
        root.addView(area, -1, -2);
        stage = new FrameLayout(this);
        area.addView(stage, new FrameLayout.LayoutParams(dp(210), dp(340), Gravity.CENTER));
        preview = new PlayerView(this);
        preview.setUseController(false);
        preview.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_ZOOM);
        preview.setShutterBackgroundColor(SURFACE);
        stage.addView(preview, -1, -1);
        View fade = new View(this);
        fade.setBackground(new GradientDrawable(GradientDrawable.Orientation.BOTTOM_TOP,
            new int[]{0x8c000000, 0, 0}));
        stage.addView(fade, -1, -1);
        // The video keeps its own surface for HDR, which cannot be clipped to a rounded outline.
        stage.addView(new Corners(this, dp(18)), -1, -1);

        status = caption("Loading…", 11);
        status.setTextColor(FG);
        status.setTypeface(null, Typeface.BOLD);
        status.setGravity(Gravity.CENTER_VERTICAL);
        status.setPadding(dp(9), dp(3), dp(9), dp(3));
        status.setBackground(rounded(0x80000000, 12));
        Drawable loop = getDrawable(R.drawable.ic_repeat);
        loop.setBounds(0, 0, dp(11), dp(11));
        status.setCompoundDrawablesRelative(loop, null, null, null);
        status.setCompoundDrawablePadding(dp(6));
        stage.addView(status, at(-2, -2, Gravity.TOP | Gravity.START, dp(12)));
        play = round(R.drawable.ic_play, "Play", 0x66000000, 52, 20, () -> {
            if (player.isPlaying()) {
                paused = true;
                player.pause();
            } else {
                paused = false;
                retried = false;
                resetProgress();
                if (player.getPlaybackState() == Player.STATE_ENDED) player.seekTo(range.startMs());
                player.play();
            }
            updatePlay();
        });
        play.setEnabled(false);
        play.setVisibility(View.INVISIBLE);
        stage.addView(play, at(dp(52), dp(52), Gravity.CENTER, 0));
        preview.setOnClickListener(v -> { if (play.isEnabled()) play.performClick(); });
        sound = round(R.drawable.ic_volume, "Mute this clip", 0x80000000, 34, 16, () -> {
            if (silentPreview) silentPreview = false;
            else muted = !muted;
            applySound();
            if (!paused && !dragging && !askingDate()) player.play();
        });
        stage.addView(sound, at(dp(48), dp(48), Gravity.TOP | Gravity.END, dp(1)));
        startTime = caption("", 12);
        startTime.setTextColor(FG);
        startTime.setTypeface(null, Typeface.BOLD);
        startTime.setFontFeatureSettings("tnum");
        startTime.setGravity(Gravity.CENTER_VERTICAL);
        startTime.setPadding(dp(12), 0, 0, 0);
        stage.addView(startTime, at(-2, dp(48), Gravity.BOTTOM | Gravity.START, 0));
        length = button(null, "", this::customLength);
        length.setVisibility(View.INVISIBLE);
        length.setBackground(null);
        length.setFontFeatureSettings("tnum");
        length.setTextColor(GOLD);
        length.setGravity(Gravity.CENTER_VERTICAL | Gravity.END);
        length.setPadding(dp(24), 0, dp(12), 0);
        stage.addView(length, at(-2, dp(48), Gravity.BOTTOM | Gravity.END, 0));
        showDateChoice(area);

        filmed = caption("", 12);
        filmed.setTextColor(FAINT);
        filmed.setGravity(Gravity.CENTER);
        filmed.setPadding(0, dp(10), 0, 0);
        root.addView(filmed, -1, -2);
        showFilmed();

        controls = new LinearLayout(this);
        controls.setOrientation(LinearLayout.VERTICAL);
        root.addView(controls, -1, -2);

        LinearLayout footer = new LinearLayout(this);
        footer.setOrientation(LinearLayout.VERTICAL);
        footer.setPadding(dp(20), dp(12), dp(20), dp(22));
        next = button(null, "Next: note & mood", () -> complete(false));
        next.setTextSize(15);
        next.setTextColor(new ColorStateList(new int[][]{{-android.R.attr.state_enabled}, {}},
            new int[]{0xff6e6962, 0xff141413}));
        StateListDrawable fill = new StateListDrawable();
        fill.addState(new int[]{-android.R.attr.state_enabled}, rounded(0xff2a2825, 14));
        fill.addState(new int[]{}, rounded(GOLD, 14));
        next.setBackground(ripple(fill, 14));
        next.setEnabled(false);
        footer.addView(next, -1, dp(48));
        Button change = button(null, "Choose a different video", this::finish);
        change.setBackground(ripple(null, 14));
        change.setTextColor(0xffe0786e);
        LinearLayout.LayoutParams below = new LinearLayout.LayoutParams(-1, dp(40));
        below.topMargin = dp(4);
        footer.addView(change, below);
        screen.addView(footer, -1, -2);
        setContentView(screen);
    }

    private void showFilmed() {
        String day = getIntent().getStringExtra("filmedOn");
        filmed.setText("Filmed " + day);
        filmed.setVisibility(day == null || askingDate() ? View.GONE : View.VISIBLE);
    }

    /** Paints the screen colour over the corners of the preview. */
    private static final class Corners extends View {
        private final Paint paint = new Paint(Paint.ANTI_ALIAS_FLAG);
        private final Path path = new Path();
        private final float radius;
        Corners(Context context, float radius) {
            super(context);
            this.radius = radius;
            paint.setColor(DARK);
        }
        @Override protected void onSizeChanged(int w, int h, int oldW, int oldH) {
            path.reset();
            path.setFillType(Path.FillType.EVEN_ODD);
            path.addRect(0, 0, w, h, Path.Direction.CW);
            path.addRoundRect(0, 0, w, h, radius, radius, Path.Direction.CW);
        }
        @Override protected void onDraw(Canvas canvas) { canvas.drawPath(path, paint); }
    }

    private boolean askingDate() {
        return dateChoice == 0 && getIntent().hasExtra("filmedLabel");
    }

    private void showDateChoice(FrameLayout stage) {
        if (!askingDate()) return;
        FrameLayout shade = new FrameLayout(this);
        shade.setBackgroundColor(0x6b000000);
        shade.setClickable(true);
        LinearLayout card = new LinearLayout(this);
        card.setOrientation(LinearLayout.VERTICAL);
        card.setPadding(dp(14), dp(14), dp(14), dp(14));
        card.setBackground(outlined(SURFACE, GOLD, 14));
        String filmed = getIntent().getStringExtra("filmedLabel");
        String current = getIntent().getStringExtra("entryLabel");
        TextView prompt = caption("Filmed on " + filmed + ". Save it to that day instead?", 14);
        prompt.setTextColor(FG);
        prompt.setPadding(0,0,0,dp(10));
        card.addView(prompt, -1, -2);
        LinearLayout choices = row(card);
        Button use = button(choices, "Use " + filmed, () -> selectDate(1));
        use.setBackground(ripple(rounded(GOLD, 10), 10));
        use.setTextColor(0xff141413);
        Button keep = button(choices, "Keep " + current, () -> selectDate(2));
        keep.setBackground(ripple(outlined(0xff262421, LINE, 10), 10));
        ((LinearLayout.LayoutParams) keep.getLayoutParams()).setMarginStart(dp(8));
        FrameLayout.LayoutParams params = new FrameLayout.LayoutParams(-1, -2, Gravity.CENTER);
        params.setMargins(dp(16), 0, dp(16), 0);
        shade.addView(card, params);
        stage.addView(shade, -1, -1);
        dateOverlay = shade;
    }

    private void selectDate(int value) {
        dateChoice = value;
        dateOverlay.setVisibility(View.GONE);
        showFilmed();
        if (next != null) next.setEnabled(rendered && !askingDate());
        if (range != null) scrub(range.start, false);
    }

    private void updatePlay() {
        if (player == null) return;
        play.setEnabled(range != null && !askingDate() && export == null);
        boolean playing = player.isPlaying();
        boolean loading = range == null || (!paused && player.getPlaybackState() == Player.STATE_BUFFERING);
        play.setImageResource(playing ? R.drawable.ic_pause : R.drawable.ic_play);
        play.setContentDescription(playing ? "Pause" : "Play");
        play.setAlpha(playing ? .35f : 1f);
        play.setVisibility(loading ? View.INVISIBLE : View.VISIBLE);
        status.setText(loading ? "Loading…" : silentPreview ? "Silent preview" : "Looping selection");
    }

    private void applySound() {
        boolean quiet = muted || silentPreview;
        player.setVolume(quiet ? 0 : 1);
        player.setAudioAttributes(AudioAttributes.DEFAULT, !quiet);
        player.setTrackSelectionParameters(player.getTrackSelectionParameters().buildUpon()
            .setTrackTypeDisabled(C.TRACK_TYPE_AUDIO, quiet).build());
        sound.setImageResource(quiet ? R.drawable.ic_mute : R.drawable.ic_volume);
        if (muted) sound.setColorFilter(GOLD);
        else sound.clearColorFilter();
        sound.setContentDescription(silentPreview ? "Retry audio" : muted ? "Unmute this clip" : "Mute this clip");
        updateStart();
        updatePlay();
    }

    private void previewWithoutAudio() {
        if (player == null || paused || muted || silentPreview || askingDate() || export != null) return;
        silentPreview = true;
        applySound();
        resetProgress();
        if (!dragging) player.play();
        Toast.makeText(this, "Previewing silently. The saved sound is unchanged.", Toast.LENGTH_SHORT).show();
    }

    private void resetProgress() {
        lastFrame = lastProgress = SystemClock.elapsedRealtime();
        lastPosition = -1;
    }

    @Override protected void onStart() {
        super.onStart();
        rendered = dragging = retried = silentPreview = false;
        layoutEditor();
        player = new ExoPlayer.Builder(this).build();
        preview.setPlayer(player);
        applySound();
        player.setVideoFrameMetadataListener((pts, release, format, mediaFormat) -> lastFrame = SystemClock.elapsedRealtime());
        player.addListener(new Player.Listener() {
            @Override public void onVideoSizeChanged(VideoSize video) {
                if (video.width <= 0 || video.height <= 0) return;
                float w = video.width * video.pixelWidthHeightRatio, h = video.height;
                boolean square = Math.abs(w - h) / Math.max(w, h) < .08f, wide = !square && w > h;
                int room = getResources().getDisplayMetrics().widthPixels - dp(40);
                ViewGroup.LayoutParams box = stage.getLayoutParams();
                box.width = Math.min(room, dp(square ? 250 : wide ? 320 : 210));
                box.height = dp(square ? 250 : wide ? 180 : 340);
                stage.setLayoutParams(box);
            }
            @Override public void onIsPlayingChanged(boolean playing) { updatePlay(); }
            @Override public void onPlayWhenReadyChanged(boolean ready, int reason) {
                if (!ready && reason == Player.PLAY_WHEN_READY_CHANGE_REASON_AUDIO_FOCUS_LOSS)
                    main.post(MomentActivity.this::previewWithoutAudio);
                updatePlay();
            }
            @Override public void onPlaybackSuppressionReasonChanged(int reason) {
                if (reason == Player.PLAYBACK_SUPPRESSION_REASON_TRANSIENT_AUDIO_FOCUS_LOSS)
                    main.post(MomentActivity.this::previewWithoutAudio);
            }
            @Override public void onPlayerError(PlaybackException error) { fallback(); }
            @Override public void onRenderedFirstFrame() {
                rendered = true;
                if (next != null) next.setEnabled(!askingDate());
            }
            @Override public void onPlaybackStateChanged(int state) {
                updatePlay();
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

    private Button step(FrameLayout parent, String label, String description, Runnable click, int gravity) {
        Button b = button(null, label, click);
        b.setContentDescription(description);
        b.setTextSize(24);
        b.setTypeface(null, Typeface.NORMAL);
        b.setBackground(new RippleDrawable(ColorStateList.valueOf(0x33e8a33d), new ColorDrawable(0xc7171615), null));
        b.setEnabled(false);
        parent.addView(b, at(dp(MomentStrip.ARROW), -1, gravity, 0));
        return b;
    }

    private void enabled(Button b, boolean active) {
        b.setEnabled(active);
        b.setTextColor(active ? FG : FAINT);
    }

    private void addControls() {
        FrameLayout film = new FrameLayout(this);
        strip = new MomentStrip(this, getIntent().getData(), range, this::scrub);
        film.addView(strip, -1, -1);
        earlier = step(film, "−", "Move 0.1 seconds earlier", () -> jog(-1), Gravity.START);
        later = step(film, "+", "Move 0.1 seconds later", () -> jog(1), Gravity.END);
        LinearLayout.LayoutParams full = new LinearLayout.LayoutParams(-1, dp(64));
        full.topMargin = dp(12);
        controls.addView(film, full);
        length.setVisibility(View.VISIBLE);
        LinearLayout details = new LinearLayout(this);
        details.setOrientation(LinearLayout.VERTICAL);
        details.setPadding(dp(20), 0, dp(20), 0);
        controls.addView(details, -1, -2);
        LinearLayout labels = row(details);
        labels.setPadding(0, dp(14), 0, dp(8));
        TextView heading = caption("QUICK LENGTH", 11);
        heading.setTypeface(null, Typeface.BOLD);
        heading.setLetterSpacing(.05f);
        heading.setTextColor(FAINT);
        labels.addView(heading);
        TextView hint = caption("Keeps your start, moves the end", 12);
        hint.setGravity(Gravity.END);
        hint.setTextColor(FAINT);
        labels.addView(hint, new LinearLayout.LayoutParams(0, -2, 1));

        LinearLayout quick = row(details);
        for (int i = 0; i < PRESETS.length; i++) {
            int n = PRESETS[i];
            Button preset = button(null, n % 10 == 0 ? n / 10 + "s" : seconds(n), () -> resize(n));
            presets[i] = preset;
            preset.setEnabled(n <= range.limit);
            preset.setAlpha(preset.isEnabled() ? 1f : .4f);
            LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(0, dp(37), 1);
            if (i > 0) params.setMarginStart(dp(6));
            quick.addView(preset, params);
        }
        TextView help = caption("Drag either gold handle to trim. Swipe to move or use − and + to jog by 0.1s.", 12);
        help.setPadding(0, dp(8), 0, 0);
        help.setTextColor(FAINT);
        details.addView(help, -1, -2);
        // Existing uploads can be adjusted, but their source cannot be replaced here.
        if (getIntent().getIntExtra("start", -1) < 0) {
            CheckBox mode = new CheckBox(this);
            mode.setText("Upload selected clip only");
            mode.setTextSize(13);
            mode.setTypeface(null, Typeface.BOLD);
            mode.setTextColor(FG);
            mode.setButtonTintList(new ColorStateList(new int[][]{{android.R.attr.state_checked}, {}}, new int[]{GOLD, MUTED}));
            mode.setChecked(clipOnly);
            mode.setOnCheckedChangeListener((button, checked) -> clipOnly = checked);
            LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, dp(44));
            params.setMargins(dp(-6), 0, 0, 0);
            details.addView(mode, params);
        }
        next.setEnabled(rendered && !askingDate());
        updateLength();
    }

    private TextView caption(String text, int size) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextSize(size);
        view.setTextColor(MUTED);
        return view;
    }

    private GradientDrawable rounded(int color, int radius) {
        GradientDrawable shape = new GradientDrawable();
        shape.setColor(color);
        shape.setCornerRadius(dp(radius));
        return shape;
    }

    private GradientDrawable outlined(int color, int line, int radius) {
        GradientDrawable shape = rounded(color, radius);
        shape.setStroke(dp(1), line);
        return shape;
    }

    private void updateStart() {
        if (range == null) return;
        int minutes = range.start / 600, tenths = range.start % 600;
        startTime.setText(minutes + ":" + (tenths < 100 ? "0" : "") + tenths / 10 + "." + tenths % 10 + (muted ? " · muted" : ""));
    }

    private int shownLength;
    private void updateLength() {
        shownLength = range.length;
        length.setText(seconds(range.length));
        length.setContentDescription("Set custom length, " + seconds(range.length));
        for (int i = 0; i < presets.length; i++) {
            boolean selected = range.length == PRESETS[i];
            presets[i].setBackground(ripple(outlined(selected ? 0x24e8a33d : SURFACE, selected ? GOLD : LINE, 10), 10));
            presets[i].setSelected(selected);
            presets[i].setTextColor(selected ? FG : MUTED);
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
    private void jog(int delta) { strip.stop(); scrub(range.start + delta, false); }
    private void resize(int n) { strip.stop(); range.resize(n); updateLength(); scrub(range.start, false); }

    private void scrub(int value, boolean moving) {
        if (player == null || range == null) return;
        dragging = moving;
        range.move(value);
        enabled(earlier, range.start > 0);
        enabled(later, range.end() < range.duration);
        if (shownLength != range.length) updateLength();
        updateStart();
        if (moving || paused || askingDate()) player.pause();
        player.seekTo(range.startMs());
        resetProgress();
        retried = false;
        if (!paused && !moving && !askingDate()) player.play();
        updatePlay();
        strip.clock(range.startMs());
    }

    private final Runnable clock = new Runnable() {
        @Override public void run() {
            if (player == null || range == null) return;
            boolean running = !dragging && !paused && !askingDate() && export == null;
            if (running) {
                long now = player.getCurrentPosition();
                long elapsed = SystemClock.elapsedRealtime();
                if (now != lastPosition) { lastPosition = now; lastProgress = elapsed; }
                if (now >= range.endMs() || player.getPlaybackState() == Player.STATE_ENDED) {
                    player.seekTo(range.startMs());
                    player.play();
                }
                strip.clock(player.getCurrentPosition());
                if (!player.isPlaying() && !muted && !silentPreview && elapsed - lastProgress > 1800) {
                    previewWithoutAudio();
                } else if (elapsed - Math.min(lastProgress, lastFrame) > 5000) {
                    if (retried) { fallback(); return; }
                    retried = true;
                    resetProgress();
                    player.setMediaItem(MediaItem.fromUri(getIntent().getData()), range.startMs());
                    player.prepare();
                    player.play();
                }
            }
            main.postDelayed(this, running ? 30 : 120);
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
        if (isFinishing() || export != null || (!standard && askingDate())) return;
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
                Intent data = new Intent().putExtra("dateChoice", dateChoice).putExtra("clipOnly", true)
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
