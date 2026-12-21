package io.github.danielsmk.hades;

import android.app.Activity;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.text.InputType;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.io.IOException;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.io.Reader;
import java.nio.charset.StandardCharsets;
import java.io.File;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;

/** Minimal pipe-backed shell UI; intentionally not advertised as a PTY terminal. */
public final class PRootShellActivity extends Activity {
    private static final int BG = Color.BLACK;
    private static final int SURFACE = Color.rgb(33, 33, 33);
    private static final int HAIRLINE = Color.rgb(63, 63, 63);
    private static final int TEXT = Color.WHITE;
    private static final int MUTED = Color.rgb(168, 168, 168);
    private static final int LIVE = Color.rgb(0, 162, 64);
    private static final int MAX_TRANSCRIPT_CHARS = 60_000;
    private static final int MAX_COMMAND_CHARS = 8_192;

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final AtomicBoolean closing = new AtomicBoolean(false);
    private final Object processLock = new Object();
    private final ExecutorService commandWriter = Executors.newSingleThreadExecutor();
    private final StringBuilder transcript = new StringBuilder();

    private TextView outputView;
    private TextView statusView;
    private ScrollView outputScroll;
    private EditText commandField;
    private Button runButton;
    private volatile Process process;
    private volatile OutputStream shellInput;

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(BG);
        getWindow().setNavigationBarColor(BG);
        getWindow().setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        setContentView(buildUi());
        appendOutput("PRoot Shell · Alpine Linux local\n");
        appendOutput("Pregătesc rootfs-ul privat la prima pornire…\n");
        startShellWorker();
    }

    private View buildUi() {
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setBackgroundColor(BG);
        root.setPadding(dp(16), dp(12), dp(16), dp(12));

        LinearLayout header = new LinearLayout(this);
        header.setGravity(Gravity.CENTER_VERTICAL);
        TextView title = new TextView(this);
        title.setText("PRoot Shell");
        title.setTextColor(TEXT);
        title.setTextSize(22);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        header.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        Button close = button("Închide", false);
        close.setOnClickListener(view -> finish());
        header.addView(close, new LinearLayout.LayoutParams(dp(112), dp(52)));
        root.addView(header);

        statusView = new TextView(this);
        statusView.setText("Se inițializează…");
        statusView.setTextColor(MUTED);
        statusView.setTextSize(15);
        statusView.setPadding(0, dp(8), 0, dp(8));
        root.addView(statusView);

        TextView notice = new TextView(this);
        notice.setText("UID 0 este simulat doar în Alpine; Android păstrează izolarea aplicației. "
                + "Fără foldere de stocare Android montate; /dev, /proc și /sys sunt legate pentru shell. "
                + "Fără PTY: vi/top și Ctrl-C nu sunt disponibile. "
                + "Shell-ul poate folosi rețeaua aplicației.");
        notice.setTextColor(MUTED);
        notice.setTextSize(16);
        notice.setLineSpacing(dp(2), 1.08f);
        notice.setPadding(dp(12), dp(10), dp(12), dp(10));
        notice.setBackground(surfaceBackground());
        root.addView(notice, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        outputScroll = new ScrollView(this);
        outputScroll.setFillViewport(true);
        outputScroll.setBackgroundColor(BG);
        outputView = new TextView(this);
        outputView.setTextColor(TEXT);
        outputView.setTextSize(16);
        outputView.setTypeface(Typeface.MONOSPACE);
        outputView.setTextIsSelectable(true);
        outputView.setGravity(Gravity.BOTTOM | Gravity.START);
        outputView.setPadding(0, dp(12), 0, dp(12));
        outputView.setLineSpacing(dp(2), 1.05f);
        outputScroll.addView(outputView, new ScrollView.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        root.addView(outputScroll, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));

        LinearLayout composer = new LinearLayout(this);
        composer.setGravity(Gravity.CENTER_VERTICAL);
        commandField = new EditText(this);
        commandField.setSingleLine(true);
        commandField.setHint("comandă Linux…");
        commandField.setHintTextColor(Color.rgb(143, 143, 143));
        commandField.setTextColor(TEXT);
        commandField.setTextSize(16);
        commandField.setTypeface(Typeface.MONOSPACE);
        commandField.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        commandField.setImeOptions(EditorInfo.IME_ACTION_SEND);
        commandField.setMinHeight(dp(52));
        commandField.setPadding(dp(14), dp(8), dp(14), dp(8));
        commandField.setBackground(surfaceBackground());
        LinearLayout.LayoutParams fieldLp = new LinearLayout.LayoutParams(0, dp(56), 1f);
        fieldLp.setMargins(0, dp(8), dp(8), 0);
        composer.addView(commandField, fieldLp);

        runButton = button("Rulează", true);
        runButton.setOnClickListener(view -> sendCommand());
        LinearLayout.LayoutParams runLp = new LinearLayout.LayoutParams(dp(104), dp(56));
        runLp.setMargins(0, dp(8), 0, 0);
        composer.addView(runButton, runLp);
        commandField.setOnEditorActionListener((view, actionId, event) -> {
            boolean enter = event != null && event.getKeyCode() == KeyEvent.KEYCODE_ENTER
                    && event.getAction() == KeyEvent.ACTION_DOWN;
            if (actionId == EditorInfo.IME_ACTION_SEND || enter) {
                sendCommand();
                return true;
            }
            return false;
        });
        root.addView(composer);
        return root;
    }

    private void startShellWorker() {
        Thread worker = new Thread(() -> {
            try {
                File rootfs = PRootShellRuntime.installRootfsIfNeeded(getApplicationContext());
                if (closing.get()) return;
                Process started = PRootShellRuntime.startShell(getApplicationContext(), rootfs);
                synchronized (processLock) {
                    if (closing.get()) {
                        terminateAsync(started);
                        return;
                    }
                    process = started;
                    shellInput = started.getOutputStream();
                }
                setStatus("Alpine rulează · PRoot · ARM64", LIVE);
                appendOutput("Rootfs: Alpine 3.25.1 · sesiune locală · scrie `exit` pentru a opri shell-ul.\n");
                try (Reader stream = new InputStreamReader(started.getInputStream(), StandardCharsets.UTF_8)) {
                    char[] buffer = new char[8192];
                    int count;
                    while (!closing.get() && (count = stream.read(buffer)) >= 0) {
                        if (count > 0) appendOutput(new String(buffer, 0, count));
                    }
                }
                int exit = started.waitFor();
                synchronized (processLock) {
                    if (process == started) {
                        process = null;
                        shellInput = null;
                    }
                }
                if (!closing.get()) {
                    setStatus("Shell oprit · cod " + exit, MUTED);
                    appendOutput("\nShell-ul s-a oprit. Închide ecranul pentru a reveni.\n");
                }
            } catch (InterruptedException interrupted) {
                Thread.currentThread().interrupt();
            } catch (Exception failure) {
                if (!closing.get()) {
                    setStatus("Shell indisponibil", Color.rgb(224, 46, 42));
                    appendOutput("\nEroare: " + safeMessage(failure) + "\n");
                }
            }
        }, "hades-proot-shell");
        worker.setDaemon(true);
        worker.start();
    }

    private void sendCommand() {
        String command = commandField.getText().toString();
        if (command.trim().isEmpty()) return;
        if (command.length() > MAX_COMMAND_CHARS) {
            appendOutput("\nComanda depășește limita de 8192 caractere.\n");
            return;
        }
        OutputStream target = shellInput;
        if (target == null || process == null) {
            appendOutput("\nShell-ul nu este pregătit sau s-a oprit.\n");
            return;
        }
        commandField.setText("");
        appendOutput("$ " + command + "\n");
        try {
            commandWriter.execute(() -> {
                try {
                    target.write((command + "\n").getBytes(StandardCharsets.UTF_8));
                    target.flush();
                } catch (IOException failure) {
                    appendOutput("\nNu pot trimite comanda: " + safeMessage(failure) + "\n");
                }
            });
        } catch (RuntimeException closedWriter) {
            appendOutput("\nSesiunea se închide.\n");
        }
    }

    private void appendOutput(String text) {
        mainHandler.post(() -> {
            if (outputView == null) return;
            transcript.append(text);
            if (transcript.length() > MAX_TRANSCRIPT_CHARS) {
                transcript.delete(0, transcript.length() - MAX_TRANSCRIPT_CHARS);
            }
            outputView.setText(transcript.toString());
            outputScroll.post(() -> outputScroll.fullScroll(View.FOCUS_DOWN));
        });
    }

    private void setStatus(String value, int color) {
        mainHandler.post(() -> {
            if (statusView != null) {
                statusView.setText(value);
                statusView.setTextColor(color);
            }
        });
    }

    private void terminateAsync(Process target) {
        Thread stopper = new Thread(() -> stopProcess(target), "hades-proot-stop");
        stopper.setDaemon(true);
        stopper.start();
    }

    private void stopProcess(Process target) {
        try {
            OutputStream input = target.getOutputStream();
            input.write("exit\n".getBytes(StandardCharsets.UTF_8));
            input.flush();
        } catch (IOException ignored) { }
        try {
            if (!target.waitFor(700, TimeUnit.MILLISECONDS)) {
                target.destroy();
                if (!target.waitFor(700, TimeUnit.MILLISECONDS)) target.destroyForcibly();
            }
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            target.destroyForcibly();
        }
    }

    @Override
    protected void onDestroy() {
        closing.set(true);
        Process running;
        synchronized (processLock) {
            running = process;
            process = null;
            shellInput = null;
        }
        if (running != null) terminateAsync(running);
        commandWriter.shutdownNow();
        super.onDestroy();
    }

    private Button button(String label, boolean primary) {
        Button button = new Button(this);
        button.setText(label);
        button.setTextSize(16);
        button.setTypeface(Typeface.DEFAULT_BOLD);
        button.setAllCaps(false);
        button.setMinHeight(dp(48));
        button.setTextColor(primary ? Color.BLACK : TEXT);
        button.setBackground(surfaceBackground(primary));
        button.setContentDescription(label);
        return button;
    }

    private GradientDrawable surfaceBackground() {
        return surfaceBackground(false);
    }

    private GradientDrawable surfaceBackground(boolean primary) {
        GradientDrawable background = new GradientDrawable();
        background.setCornerRadius(dp(18));
        background.setColor(primary ? Color.WHITE : SURFACE);
        if (!primary) background.setStroke(dp(1), HAIRLINE);
        return background;
    }

    private int dp(int value) {
        return Math.round(value * getResources().getDisplayMetrics().density);
    }

    private static String safeMessage(Throwable failure) {
        String message = failure.getMessage();
        return message == null || message.trim().isEmpty()
                ? failure.getClass().getSimpleName() : message;
    }
}
