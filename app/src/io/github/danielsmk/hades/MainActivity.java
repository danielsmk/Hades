package io.github.danielsmk.hades;

import android.Manifest;
import android.app.Activity;
import android.content.ComponentName;
import android.content.pm.PackageManager;
import android.provider.Settings;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.speech.RecognizerIntent;
import android.text.InputType;
import android.view.Gravity;
import android.view.View;
import android.view.ViewGroup;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Button;
import android.widget.EditText;
import android.widget.HorizontalScrollView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.File;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.Iterator;
import java.util.Locale;
import java.util.UUID;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Hades v0.8 — client subțire cu update din aplicație (manifest + APK de pe
 * core, SHA-256 verificat înainte de instalare, PackageInstaller), cu pairing prin token, chat cu streaming SSE,
 * notificări de aprobare, mâini sigure (citire ecran + tap doar prin poartă) și
 * outbox sincronizat ca propuneri de memorie (aprobarea rămâne la Lord). Creierul trăiește pe laptop
 * (core loop-v8); telefonul arată starea reală din status.json (public pe tailnet,
 * fără digest), iar misiunile, aprobările, istoricul și memoria cer tokenul primit
 * la pairing (header X-Hades-Token). Nimic de scenariu: ce lipsește se spune cinstit.
 */
public class MainActivity extends Activity {
    private static final int GOLD = Color.parseColor("#FFFFFF");
    private static final int GOLD_LIGHT = Color.parseColor("#CDCDCD");
    private static final int TEXT = Color.parseColor("#FFFFFF");
    private static final int MUTED = Color.parseColor("#A8A8A8");
    private static final int BG = Color.parseColor("#000000");
    private static final int GREEN = Color.parseColor("#00A240");
    private static final int RED = Color.parseColor("#FF6B61");
    private static final int GRAY = Color.parseColor("#8F8F8F");
    private static final String[] FSM = {
            "RESTORE", "COMPACT", "CLASSIFY", "BUILD", "RUN", "SAVE", "SELF", "RESPOND", "DONE"
    };
    private static final int REQ_VOICE = 42;
    private static final int REQ_VOICE_MISSION = 43;

    private LinearLayout mainRoot;
    private final View[] tabPanels = new View[4];
    private final Button[] navButtons = new Button[4];
    private int activeTab = 0;
    private LinearLayout approvalsBox;
    // Recuperare idempotentă (felia 1): misiuni trimise din app, cu ID
    // persistent; starea se recitește pe ID la reconectare, fără dubluri.
    private LinearLayout operationsBox;
    private final Object operationsLock = new Object();
    private final AtomicBoolean operationsReconciling = new AtomicBoolean(false);
    private final AtomicBoolean missionSending = new AtomicBoolean(false);
    private TextView headerBadgeView;
    // Ecran principal stil Poki (v0.10): stare discretă sus, avatar + întrebare
    // mare în centru, chips cu acțiuni reale, composer jos.
    private TextView heroStateView;
    private TextView heroSubView;
    private Button approvalsChip;
    private TextView streamTitleView;
    private ScrollView chatScroll;
    private LinearLayout conversationsPanel;
    private LinearLayout statusBox;
    private LinearLayout conversationsBox;
    private LinearLayout conversationHistoryBox;
    private EditText newConversationField;
    private TextView missionConvView;
    private LinearLayout goalsBox;
    private EditText goalField;
    private LinearLayout jobsBox;
    private EditText jobTitleField;
    private EditText jobMissionField;
    private EditText jobIntervalField;
    private LinearLayout feedBox;
    private volatile String activeConversationId = "";
    private LinearLayout historyBox;
    private LinearLayout memoryBox;
    private LinearLayout outboxBox;
    private EditText captureField;
    private EditText missionField;
    private EditText statusUrlField;
    private EditText pcUrlField;
    private EditText pairCodeField;
    private TextView pairStatusView;
    private Button disconnectBtn;
    private LinearLayout webRoot;
    private WebView webView;
    private boolean refreshing = false;
    private final Object outboxLock = new Object();
    private final AtomicBoolean outboxSyncing = new AtomicBoolean(false);
    private TextView streamStateView;
    private TextView streamAnswerView;
    private TextView streamLogView;
    private LinearLayout streamCard;
    private String lastHistoryAssistantText = "";
    private String streamFinalText = "";
    private TextView handsStatusView;
    private LinearLayout handsElementsBox;
    private LinearLayout artifactsBox;
    private LinearLayout identityBox;
    private EditText recipientField;
    private EditText payloadField;
    private EditText budgetField;
    private EditText tierField;
    private volatile String lastScreenPackage = "";
    // Update din aplicație (v0.8)
    private TextView updateStatusView;
    private LinearLayout updateCardBox;
    private ProgressBar updateProgress;
    private Button checkUpdateBtn;
    private Button downloadUpdateBtn;
    private Button installUpdateBtn;
    private volatile Updater.Manifest pendingManifest;
    private volatile File downloadedApk;
    private final AtomicBoolean updateBusy = new AtomicBoolean(false);
    private long lastInstallStatusShownAt = 0;
    private volatile boolean streamRunning = false;
    private final StringBuilder streamAnswer = new StringBuilder();
    // „Mai mult” = hub cu sub-ecrane (v0.21): fiecare meniu are pagina lui,
    // iar restul aplicației ajunge direct la ele prin openMore(...).
    private static final String MORE_UPDATE = "update";
    private static final String MORE_IDENTITY = "identity";
    private static final String MORE_ARTIFACTS = "artifacts";
    private static final String MORE_STATUS = "status";
    private static final String MORE_HANDS = "hands";
    private static final String MORE_CAPTURE = "capture";
    private static final String MORE_CONNECT = "connect";
    private static final String MORE_PC = "pc"; // rând-acțiune: deschide PC-ul, nu are pagină
    private android.widget.FrameLayout moreHost;
    private View moreHubView;
    private final java.util.LinkedHashMap<String, LinearLayout> moreCols = new java.util.LinkedHashMap<>();
    private final java.util.HashMap<String, View> morePageViews = new java.util.HashMap<>();
    private final java.util.HashMap<String, TextView> moreRowSubs = new java.util.HashMap<>();
    private String activeMorePage = null;
    private String lastBadgeText = "";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        buildMain();
        setContentView(mainRoot);
        requestNotificationPermission();
        startWatcherIfPaired();
        startStream();
        JSONObject cache = Status.cached(this);
        if (cache != null) render(cache, false);
        renderOutbox();
        renderOperations();
        reconcileOperations();
        // Verificare update la pornire (doar cu pairing; eșecul e tăcut,
        // se vede doar în cardul Mai mult → Actualizare).
        checkUpdate(false);
        sendAppInventory();
    }

    /** Inventarul real de aplicații lansabile (etichetă→pachet) spre core,
     *  ca „deschide muse/notițe” să rezolve pe etichete, nu pe ghicit. */
    private void sendAppInventory() {
        if (!Status.paired(this)) return;
        new Thread(() -> {
            try {
                android.content.pm.PackageManager pm = getPackageManager();
                android.content.Intent q = new android.content.Intent(
                        android.content.Intent.ACTION_MAIN)
                        .addCategory(android.content.Intent.CATEGORY_LAUNCHER);
                org.json.JSONArray apps = new org.json.JSONArray();
                java.util.HashSet<String> seen = new java.util.HashSet<>();
                for (android.content.pm.ResolveInfo ri
                        : pm.queryIntentActivities(q, 0)) {
                    String pkg = ri.activityInfo.packageName;
                    if (!seen.add(pkg)) continue;
                    JSONObject a = new JSONObject();
                    a.put("label", String.valueOf(ri.loadLabel(pm)));
                    a.put("package_name", pkg);
                    apps.put(a);
                }
                JSONObject body = new JSONObject();
                body.put("apps", apps);
                Status.post(this, "/device/apps", body);
            } catch (Exception ignored) { /* inventarul e best-effort */ }
        }).start();
    }

    @Override
    protected void onResume() {
        super.onResume();
        refresh();
        showInstallStatusIfNew();
        updateHandsUi();
        startWatcherIfPaired();
        if (!streamRunning) startStream();
    }

    // ---------- construcție UI ----------
    // Design v0.6 (experiență similară Muse): navigație jos Chat / Feed /
    // Goals / Mai mult, bule de conversație, composer fix cu mic + trimitere,
    // stare FSM vizibilă în Chat, carduri glass aur-pe-obsidian, tipografie
    // mare (corp >= 16sp), spațiere 16-20dp, touch targets >= 48dp.

    private int dp(int v) {
        return Math.round(v * getResources().getDisplayMetrics().density);
    }

    private TextView text(String s, float sizeSp, int color, boolean bold) {
        TextView t = new TextView(this);
        t.setText(s);
        t.setTextSize(sizeSp);
        t.setTextColor(color);
        if (bold) t.setTypeface(Typeface.DEFAULT_BOLD);
        t.setLineSpacing(0, 1.28f);
        return t;
    }

    /** Suprafață glass discretă: semitransparentă peste obsidian, bordură aurie fină. */
    private GradientDrawable glassBg(int radiusDp, int fillArgb, int strokeColor) {
        GradientDrawable g = new GradientDrawable();
        g.setColor(fillArgb);
        g.setCornerRadius(dp(radiusDp));
        g.setStroke(dp(1), strokeColor);
        return g;
    }

    private GradientDrawable cardBg() {
        return glassBg(20, Color.argb(255, 33, 33, 33), Color.parseColor("#2F2F2F"));
    }

    private LinearLayout card() {
        LinearLayout c = new LinearLayout(this);
        c.setOrientation(LinearLayout.VERTICAL);
        c.setBackground(cardBg());
        c.setPadding(dp(18), dp(16), dp(18), dp(16));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, dp(8), 0, dp(8));
        c.setLayoutParams(lp);
        return c;
    }

    /** Card de listă (aprobare / propunere / feed / obiectiv / job): mai plat decât secțiunea. */
    private LinearLayout itemCard() {
        LinearLayout c = new LinearLayout(this);
        c.setOrientation(LinearLayout.VERTICAL);
        c.setBackground(glassBg(20, Color.argb(255, 33, 33, 33), Color.parseColor("#2F2F2F")));
        c.setPadding(dp(18), dp(16), dp(18), dp(16));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, dp(6), 0, dp(6));
        c.setLayoutParams(lp);
        return c;
    }

    /** Etichetă mică deasupra titlului unui card (sursă / tip / stare). */
    private TextView eyebrow(String s, int color) {
        TextView t = text(s, 14, color, true);
        t.setLetterSpacing(0.08f);
        t.setPadding(0, 0, 0, dp(4));
        return t;
    }

    /** Titlu de pagină (Feed / Obiective / Mai mult): cel mai mare text din tab. */
    private TextView pageTitle(String s) {
        TextView t = text(s, 30, TEXT, true);
        t.setPadding(0, dp(6), 0, dp(2));
        return t;
    }

    private TextView pageSub(String s) {
        TextView t = text(s, 16, MUTED, false);
        t.setPadding(0, 0, 0, dp(14));
        return t;
    }

    /** Titlu de secțiune în pagină: sub titlul paginii, peste titlul de card. */
    private TextView sectionTitle(String s) {
        TextView t = text(s, 20, TEXT, true);
        t.setPadding(0, dp(22), 0, dp(2));
        return t;
    }

    private TextView sectionSub(String s) {
        TextView t = text(s, 15, MUTED, false);
        t.setPadding(0, 0, 0, dp(8));
        return t;
    }

    /** Titlu în interiorul unui card (Setări agent / Mâini / Captură / Outbox / Setări). */
    private TextView cardTitle(String s) {
        TextView t = text(s, 18, TEXT, true);
        t.setPadding(0, 0, 0, dp(6));
        return t;
    }

    /** Stare goală cinstită, în română: spune ce lipsește și ce urmează. */
    private LinearLayout emptyState(String s) {
        LinearLayout c = itemCard();
        TextView t = text(s, 16, MUTED, false);
        t.setGravity(Gravity.CENTER);
        t.setPadding(dp(8), dp(14), dp(8), dp(14));
        c.addView(t);
        return c;
    }

    private View divider() {
        View v = new View(this);
        v.setBackgroundColor(Color.parseColor("#2F2F2F"));
        v.setLayoutParams(new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(1)));
        return v;
    }

    private Button bigButton(String label, boolean primary) {
        Button b = new Button(this);
        b.setText(label);
        b.setTextSize(17);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setAllCaps(false);
        b.setMinHeight(dp(56));
        b.setPadding(dp(16), dp(12), dp(16), dp(12));
        GradientDrawable g = new GradientDrawable();
        g.setCornerRadius(dp(999));
        if (primary) {
            g.setColor(GOLD);
            b.setTextColor(Color.BLACK);
        } else {
            g.setColor(Color.argb(255, 33, 33, 33));
            g.setStroke(dp(1), Color.parseColor("#414141"));
            b.setTextColor(Color.WHITE);
        }
        b.setBackground(g);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, dp(6), 0, dp(6));
        b.setLayoutParams(lp);
        return b;
    }

    /** Buton rotund de composer (mic / trimitere), 52dp — peste pragul de 48dp. */
    private Button roundButton(String label, boolean primary, String description) {
        Button b = new Button(this);
        b.setText(label);
        b.setTextSize(primary ? 24 : 20);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setAllCaps(false);
        b.setPadding(0, 0, 0, 0);
        b.setContentDescription(description);
        GradientDrawable g = new GradientDrawable();
        g.setCornerRadius(dp(26));
        if (primary) {
            g.setColor(GOLD);
            b.setTextColor(Color.BLACK);
        } else {
            g.setColor(Color.argb(255, 33, 33, 33));
            g.setStroke(dp(1), Color.parseColor("#414141"));
            b.setTextColor(Color.WHITE);
        }
        b.setBackground(g);
        b.setLayoutParams(new LinearLayout.LayoutParams(dp(52), dp(52)));
        return b;
    }

    /** Buton rotund cu iconita vectoriala reala, nu glif de font. */
    private android.widget.ImageButton iconButton(int iconRes, boolean primary, String desc) {
        android.widget.ImageButton b = new android.widget.ImageButton(this);
        b.setImageResource(iconRes);
        b.setScaleType(android.widget.ImageView.ScaleType.CENTER);
        b.setContentDescription(desc);
        b.setPadding(dp(13), dp(13), dp(13), dp(13));
        GradientDrawable g = new GradientDrawable();
        g.setShape(GradientDrawable.OVAL);
        if (primary) {
            g.setColor(Color.WHITE);
        } else {
            g.setColor(Color.argb(255, 33, 33, 33));
            g.setStroke(dp(1), Color.parseColor("#414141"));
        }
        b.setBackground(g);
        b.setLayoutParams(new LinearLayout.LayoutParams(dp(52), dp(52)));
        return b;
    }

    /** Chip de sugestie pe ecranul principal: mare (64dp), iconiță + etichetă, acțiune reală. */
    private Button chipButton(String label, String description) {
        Button b = new Button(this);
        b.setText(label);
        b.setTextSize(17);
        b.setTypeface(Typeface.DEFAULT_BOLD);
        b.setAllCaps(false);
        b.setTextColor(TEXT);
        b.setGravity(Gravity.CENTER);
        b.setMinHeight(dp(64));
        b.setPadding(dp(10), dp(12), dp(10), dp(12));
        b.setContentDescription(description);
        b.setBackground(glassBg(20, Color.argb(255, 33, 33, 33),
                Color.parseColor("#2F2F2F")));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        lp.setMargins(dp(4), dp(4), dp(4), dp(4));
        b.setLayoutParams(lp);
        return b;
    }

    private EditText field(String hint, String value) {
        EditText e = new EditText(this);
        e.setHint(hint);
        e.setHintTextColor(GRAY);
        e.setText(value);
        e.setTextColor(TEXT);
        e.setTextSize(17);
        e.setMinHeight(dp(52));
        e.setLineSpacing(0, 1.25f);
        e.setBackground(glassBg(16, Color.argb(255, 23, 23, 23), Color.parseColor("#2F2F2F")));
        e.setPadding(dp(16), dp(12), dp(16), dp(12));
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        lp.setMargins(0, dp(6), 0, dp(6));
        e.setLayoutParams(lp);
        return e;
    }

    private LinearLayout panelColumn() {
        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        col.setBackgroundColor(BG);
        col.setPadding(dp(18), dp(14), dp(18), dp(24));
        return col;
    }

    private ScrollView scrollPanel(LinearLayout col) {
        ScrollView sv = new ScrollView(this);
        sv.setBackgroundColor(BG);
        sv.setFillViewport(true);
        sv.addView(col);
        return sv;
    }

    /** Bulă de conversație: Lord dreapta, aur discret; Hades stânga, suprafață închisă. */
    private View bubble(String role, String body, String when) {
        boolean mine = "user".equals(role);
        LinearLayout outer = new LinearLayout(this);
        outer.setOrientation(LinearLayout.HORIZONTAL);
        outer.setGravity(mine ? Gravity.END : Gravity.START);
        LinearLayout.LayoutParams outerLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        outerLp.setMargins(0, dp(5), 0, dp(5));
        outer.setLayoutParams(outerLp);

        LinearLayout b = new LinearLayout(this);
        b.setOrientation(LinearLayout.VERTICAL);
        b.setPadding(dp(16), dp(12), dp(16), dp(12));
        GradientDrawable g = new GradientDrawable();
        float r = dp(20);
        float tail = dp(5);
        // Colțul „coadă” spre expeditor: dreapta-jos la Lord, stânga-jos la Hades.
        g.setCornerRadii(mine
                ? new float[]{r, r, r, r, tail, tail, r, r}
                : new float[]{r, r, r, r, r, r, tail, tail});
        if (mine) {
            g.setColor(Color.argb(255, 48, 48, 48));
            g.setStroke(dp(1), Color.parseColor("#414141"));
        } else {
            g.setColor(Color.argb(255, 33, 33, 33));
            g.setStroke(dp(1), Color.parseColor("#2F2F2F"));
        }
        b.setBackground(g);
        int maxW = (int) (getResources().getDisplayMetrics().widthPixels * 0.84f);
        b.setLayoutParams(new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        b.setMinimumWidth(dp(120));

        String who = mine ? "Tu" : "assistant".equals(role) ? "Hades" : role;
        b.addView(eyebrow(who + (when == null || when.isEmpty() ? "" : " · " + when),
                mine ? GOLD_LIGHT : MUTED));
        TextView bodyView = text(body == null ? "" : body, 17, TEXT, false);
        bodyView.setMaxWidth(maxW - dp(32));
        b.addView(bodyView);
        outer.addView(b);
        return outer;
    }

    private void scrollChatToBottom() {
        if (chatScroll == null) return;
        chatScroll.post(() -> chatScroll.fullScroll(View.FOCUS_DOWN));
    }

    // ---------- „Mai mult”: hub + sub-ecrane legate între ele ----------

    /** Pagină de detaliu din „Mai mult”: antet cu înapoi + titlu, conținut sub el. */
    private LinearLayout subPage(String key, String title) {
        LinearLayout col = panelColumn();
        LinearLayout head = new LinearLayout(this);
        head.setOrientation(LinearLayout.HORIZONTAL);
        head.setGravity(Gravity.CENTER_VERTICAL);
        head.setPadding(0, 0, 0, dp(8));
        android.widget.ImageButton back = iconButton(R.drawable.ic_back, false, "Înapoi la Mai mult");
        back.setOnClickListener(v -> showMorePage(null));
        head.addView(back);
        TextView t = text(title, 26, TEXT, true);
        t.setPadding(dp(14), 0, 0, 0);
        head.addView(t);
        col.addView(head);
        moreCols.put(key, col);
        return col;
    }

    /** Hub + toate paginile într-un singur panou; una singură e vizibilă. */
    private View buildMoreHost(LinearLayout hubCol) {
        moreHost = new android.widget.FrameLayout(this);
        moreHost.setBackgroundColor(BG);
        moreHubView = scrollPanel(hubCol);
        moreHost.addView(moreHubView, new android.widget.FrameLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        for (java.util.Map.Entry<String, LinearLayout> e : moreCols.entrySet()) {
            View page = scrollPanel(e.getValue());
            page.setVisibility(View.GONE);
            morePageViews.put(e.getKey(), page);
            moreHost.addView(page, new android.widget.FrameLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        }
        return moreHost;
    }

    /** Rând de meniu în hub: iconiță, titlu, stare vie, chevron; apăsarea are ripple. */
    private LinearLayout hubRow(int iconRes, String title, String subtitle, String key) {
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(dp(14), dp(12), dp(14), dp(12));
        row.setMinimumHeight(dp(72));
        row.setClickable(true);
        row.setFocusable(true);
        GradientDrawable mask = new GradientDrawable();
        mask.setColor(Color.WHITE);
        mask.setCornerRadius(dp(20));
        row.setBackground(new android.graphics.drawable.RippleDrawable(
                android.content.res.ColorStateList.valueOf(Color.argb(48, 255, 255, 255)),
                cardBg(), mask));
        LinearLayout.LayoutParams rowLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        rowLp.setMargins(0, dp(5), 0, dp(5));
        row.setLayoutParams(rowLp);

        android.widget.ImageView icon = new android.widget.ImageView(this);
        icon.setImageResource(iconRes);
        icon.setScaleType(android.widget.ImageView.ScaleType.CENTER);
        icon.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        GradientDrawable iconBg = new GradientDrawable();
        iconBg.setShape(GradientDrawable.OVAL);
        iconBg.setColor(Color.parseColor("#171717"));
        iconBg.setStroke(dp(1), Color.parseColor("#2F2F2F"));
        icon.setBackground(iconBg);
        row.addView(icon, new LinearLayout.LayoutParams(dp(44), dp(44)));

        LinearLayout col = new LinearLayout(this);
        col.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams colLp = new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        colLp.setMargins(dp(14), 0, dp(8), 0);
        col.addView(text(title, 17, TEXT, true));
        TextView sub = text(subtitle, 15, MUTED, false);
        col.addView(sub);
        row.addView(col, colLp);
        moreRowSubs.put(key, sub);

        android.widget.ImageView chevron = new android.widget.ImageView(this);
        chevron.setImageResource(R.drawable.ic_chevron);
        chevron.setColorFilter(GRAY);
        chevron.setImportantForAccessibility(View.IMPORTANT_FOR_ACCESSIBILITY_NO);
        row.addView(chevron, new LinearLayout.LayoutParams(dp(24), dp(24)));

        row.setOnClickListener(v -> {
            if (MORE_PC.equals(key)) openPc();
            else showMorePage(key);
        });
        return row;
    }

    private void setRowSub(String key, String s, int color) {
        TextView t = moreRowSubs.get(key);
        if (t == null) return;
        t.setText(s);
        t.setTextColor(color);
    }

    /** null = hub. Păstrează pagina deschisă la schimbarea tab-ului; „Mai mult” apăsat din nou = hub. */
    private void showMorePage(String key) {
        if (key != null && !morePageViews.containsKey(key)) key = null;
        activeMorePage = key;
        if (moreHubView != null) moreHubView.setVisibility(key == null ? View.VISIBLE : View.GONE);
        for (java.util.Map.Entry<String, View> e : morePageViews.entrySet()) {
            boolean on = e.getKey().equals(key);
            e.getValue().setVisibility(on ? View.VISIBLE : View.GONE);
            if (on && e.getValue() instanceof ScrollView) ((ScrollView) e.getValue()).scrollTo(0, 0);
        }
        if (key == null) refreshMoreHub();
        // Deschiderea paginii Stare = ce făcea înainte badge-ul LIVE: reîmprospătează.
        if (MORE_STATUS.equals(key)) refresh();
    }

    /** Orice parte a aplicației ajunge direct la un meniu: tab-ul Mai mult + pagina cerută. */
    private void openMore(String key) {
        showTab(3);
        showMorePage(key);
    }

    /** Subtitlurile din hub spun starea reală, nu texte fixe. */
    private void refreshMoreHub() {
        if (moreRowSubs.isEmpty()) return;
        boolean updateReady = pendingManifest != null;
        setRowSub(MORE_UPDATE, "v" + Updater.localVersionName(this)
                + (updateReady ? " · update disponibil" : ""), updateReady ? TEXT : MUTED);

        if (lastBadgeText.isEmpty()) {
            setRowSub(MORE_STATUS, "Se verifică…", MUTED);
        } else {
            int c = "LIVE".equals(lastBadgeText) ? GREEN
                    : ("STALE".equals(lastBadgeText) ? GOLD_LIGHT : RED);
            setRowSub(MORE_STATUS, lastBadgeText + " · jurnal de evenimente", c);
        }

        boolean handsOn = handsActive();
        boolean handsEnabled = Status.prefs(this).getBoolean("hands_enabled", true);
        if (handsOn && handsEnabled) setRowSub(MORE_HANDS, "Active", GREEN);
        else if (handsOn) setRowSub(MORE_HANDS, "Oprite din kill-switch", MUTED);
        else setRowSub(MORE_HANDS, "Oprite — se activează din setările Android", MUTED);

        int waiting = syncableCount();
        setRowSub(MORE_CAPTURE, waiting == 0 ? "Nimic în așteptare"
                : waiting + (waiting == 1 ? " captură așteaptă sincronizarea"
                                          : " capturi așteaptă sincronizarea"),
                waiting == 0 ? MUTED : TEXT);

        if (Status.paired(this)) {
            String id = Status.deviceId(this);
            setRowSub(MORE_CONNECT, id.isEmpty() ? "Conectat" : "Conectat ca " + id, GREEN);
        } else {
            setRowSub(MORE_CONNECT, "Neconectat — necesar pentru misiuni și aprobări", RED);
        }
    }

    /** Acțiune blocată de lipsa pairing-ului: spune de ce și duce direct la Conectare. */
    private void needPairing(String why) {
        runOnUiThread(() -> {
            toast("Conectează telefonul întâi — " + why);
            openMore(MORE_CONNECT);
        });
    }

    /** Stare goală acționabilă: spune ce lipsește și are butonul care o rezolvă. */
    private LinearLayout pairingNeeded(String reason) {
        LinearLayout c = itemCard();
        TextView t = text("Telefonul nu e conectat la Hades — " + reason + ".", 16, MUTED, false);
        t.setPadding(dp(4), dp(4), dp(4), dp(6));
        c.addView(t);
        Button go = bigButton("Conectează telefonul", true);
        go.setOnClickListener(v -> openMore(MORE_CONNECT));
        c.addView(go);
        return c;
    }

    /** Buton „Înapoi” cu iconiță vectorială (ecranele de WebView). */
    private Button backButton() {
        Button b = bigButton("Înapoi", false);
        android.graphics.drawable.Drawable d = getDrawable(R.drawable.ic_back);
        if (d != null) {
            d = d.mutate();
            d.setBounds(0, 0, dp(22), dp(22));
            b.setCompoundDrawables(d, null, null, null);
            b.setCompoundDrawablePadding(dp(10));
        }
        b.setContentDescription("Înapoi la Hades");
        return b;
    }

    /** Comutator colapsabil: chevron vectorial în loc de ▴/▾ din font. */
    private void setChevron(Button b, boolean open) {
        android.graphics.drawable.Drawable d = getDrawable(
                open ? R.drawable.ic_chevron_up : R.drawable.ic_chevron_down);
        if (d != null) {
            d = d.mutate();
            d.setBounds(0, 0, dp(20), dp(20));
        }
        b.setCompoundDrawables(null, null, d, null);
        b.setCompoundDrawablePadding(dp(8));
    }

    /** Intrare eșalonată: fiecare element urcă 18dp și apare, pe rând, în ~460ms. */
    private void stagger(View[] views) {
        for (int i = 0; i < views.length; i++) {
            View v = views[i];
            v.setAlpha(0f);
            v.setTranslationY(dp(18));
            v.animate().alpha(1f).translationY(0f).setStartDelay(90L * i)
                    .setDuration(460)
                    .setInterpolator(new android.view.animation.DecelerateInterpolator())
                    .start();
        }
    }

    /** Comută tab-ul vizibil și restilează navigația de jos. */
    private void showTab(int index) {
        activeTab = index;
        for (int i = 0; i < tabPanels.length; i++) {
            if (tabPanels[i] != null) {
                tabPanels[i].setVisibility(i == index ? View.VISIBLE : View.GONE);
            }
            if (navButtons[i] != null) {
                boolean selected = i == index;
                Button b = navButtons[i];
                b.setSelected(selected);
                b.setTextColor(selected ? Color.WHITE : Color.parseColor("#8F8F8F"));
                b.setTypeface(selected ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
                android.graphics.drawable.Drawable[] cd = b.getCompoundDrawables();
                if (cd[1] != null) {
                    cd[1].setTint(selected ? Color.WHITE : Color.parseColor("#8F8F8F"));
                }
                if (selected) {
                    // Pastilă de suprafață: starea activă se vede fără culoare nouă.
                    GradientDrawable pill = new GradientDrawable();
                    pill.setColor(Color.parseColor("#212121"));
                    pill.setStroke(dp(1), Color.parseColor("#2F2F2F"));
                    pill.setCornerRadius(dp(999));
                    b.setBackground(pill);
                } else {
                    b.setBackgroundColor(Color.TRANSPARENT);
                }
            }
        }
        // Fără scroll automat la Chat: primul lucru văzut e ecranul principal
        // (avatar + întrebare + chips). Scroll-ul la răspuns rămâne la stream.
    }

    private Button navButton(String icon, String label, int index) {
        Button b = new Button(this);
        b.setText(label);
        b.setTextSize(14);
        b.setTypeface(Typeface.DEFAULT);
        int[] navIcons = {R.drawable.ic_chat, R.drawable.ic_feed,
                R.drawable.ic_target, R.drawable.ic_grid};
        android.graphics.drawable.Drawable ni = getDrawable(navIcons[index]);
        if (ni != null) ni = ni.mutate();
        if (ni != null) {
            ni.setBounds(0, 0, dp(24), dp(24));
            b.setCompoundDrawables(null, ni, null, null);
            b.setCompoundDrawablePadding(dp(4));
        }
        b.setAllCaps(false);
        b.setLineSpacing(0, 1.1f);
        b.setPadding(dp(4), dp(6), dp(4), dp(6));
        b.setMinHeight(dp(64));
        b.setMinWidth(dp(48));
        b.setContentDescription(label);
        LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                0, dp(64), 1f);
        lp.setMargins(dp(3), 0, dp(3), 0);
        b.setLayoutParams(lp);
        // „Mai mult” apăsat din nou, când e deja activ, întoarce la hub.
        b.setOnClickListener(v -> {
            if (index == 3 && activeTab == 3) showMorePage(null);
            else showTab(index);
        });
        return b;
    }

    private void buildMain() {
        mainRoot = new LinearLayout(this);
        mainRoot.setOrientation(LinearLayout.VERTICAL);
        mainRoot.setBackgroundColor(BG);
        // Respectă inset-ul de jos (bara de gesturi): nav-ul rămâne întreg
        // în fereastră, cu ținta tactilă completă, nu tăiat de sistem.
        mainRoot.setFitsSystemWindows(true);
        mainRoot.setPadding(0, 0, 0, dp(28));
        mainRoot.setOnApplyWindowInsetsListener((v, insets) -> {
            v.setPadding(0, 0, 0, Math.max(insets.getSystemWindowInsetBottom(), dp(28)));
            return insets;
        });

        // Antet slim: titlu + insignă LIVE/STALE/OFFLINE + reîmprospătare
        LinearLayout header = new LinearLayout(this);
        header.setOrientation(LinearLayout.HORIZONTAL);
        header.setGravity(Gravity.CENTER_VERTICAL);
        header.setPadding(dp(16), dp(12), dp(16), dp(6));
        android.widget.ImageButton headerMenu = iconButton(R.drawable.ic_menu, false, "Mai mult");
        headerMenu.setLayoutParams(new LinearLayout.LayoutParams(dp(52), dp(52)));
        headerMenu.setOnClickListener(v -> openMore(null));
        header.addView(headerMenu);
        View spacer = new View(this);
        spacer.setLayoutParams(new LinearLayout.LayoutParams(0, dp(1), 1f));
        header.addView(spacer);
        headerBadgeView = text("● …", 14, MUTED, true);
        headerBadgeView.setPadding(dp(10), dp(6), dp(10), dp(6));
        headerBadgeView.setMinHeight(dp(48));
        headerBadgeView.setMinWidth(dp(48));
        headerBadgeView.setGravity(Gravity.CENTER);
        headerBadgeView.setContentDescription("Starea Hades — deschide detaliile");
        headerBadgeView.setOnClickListener(v -> openMore(MORE_STATUS));
        header.addView(headerBadgeView);
        android.widget.ImageButton headerNew = iconButton(R.drawable.ic_edit, false, "Conversație nouă");
        LinearLayout.LayoutParams newLp = new LinearLayout.LayoutParams(dp(52), dp(52));
        newLp.setMargins(dp(8), 0, 0, 0);
        headerNew.setLayoutParams(newLp);
        headerNew.setOnClickListener(v -> createConversation());
        header.addView(headerNew);
        mainRoot.addView(header);

        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setLayoutParams(new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        mainRoot.addView(content);

        // ================= CHAT =================
        LinearLayout chatPanel = new LinearLayout(this);
        chatPanel.setOrientation(LinearLayout.VERTICAL);
        GradientDrawable chatBg = new GradientDrawable(
                GradientDrawable.Orientation.TOP_BOTTOM,
                new int[]{Color.parseColor("#0B0B0F"), Color.parseColor("#0B0B0F"),
                        Color.parseColor("#241611")});
        chatPanel.setBackground(chatBg);
        LinearLayout chatCol = panelColumn();

        // ===== Remix Chat (v0.21): negru cald, un singur accent ember, ecran de lucru.
        // Marca e singurul bloc plin; titlul serif aliniat la stânga; intrare eșalonată. =====
        final int EMBER = Color.parseColor("#FF5A1F");
        final int INK = Color.parseColor("#0B0B0F");
        LinearLayout hero = new LinearLayout(this);
        hero.setOrientation(LinearLayout.VERTICAL);
        hero.setGravity(Gravity.START);
        hero.setPadding(dp(22), dp(26), dp(22), dp(8));

        android.widget.ImageView avatar = new android.widget.ImageView(this);
        avatar.setImageResource(R.drawable.ic_trident);
        avatar.setColorFilter(INK);
        avatar.setScaleType(android.widget.ImageView.ScaleType.CENTER);
        avatar.setContentDescription("Hades");
        GradientDrawable avatarBg = new GradientDrawable();
        avatarBg.setShape(GradientDrawable.RECTANGLE);
        avatarBg.setCornerRadius(dp(26));
        avatarBg.setColor(EMBER);
        avatar.setBackground(avatarBg);
        LinearLayout.LayoutParams avatarLp = new LinearLayout.LayoutParams(dp(76), dp(76));
        avatarLp.setMargins(0, dp(8), 0, 0);
        avatar.setLayoutParams(avatarLp);
        hero.addView(avatar);

        int hour = java.util.Calendar.getInstance().get(java.util.Calendar.HOUR_OF_DAY);
        String greeting = hour < 5 ? "Noapte bună, Lord."
                : hour < 12 ? "Bună dimineața, Lord."
                : hour < 18 ? "Bună ziua, Lord." : "Bună seara, Lord.";
        TextView greet = text(greeting, 38, Color.WHITE, false);
        greet.setTypeface(Typeface.SERIF, Typeface.BOLD);
        greet.setLetterSpacing(-0.02f);
        greet.setLineSpacing(0, 1.05f);
        greet.setGravity(Gravity.START);
        greet.setPadding(0, dp(30), 0, 0);
        hero.addView(greet);
        TextView question = text("Ce face Hades acum?", 28, Color.parseColor("#8A8A8A"), false);
        question.setGravity(Gravity.START);
        question.setPadding(0, dp(4), 0, dp(24));
        hero.addView(question);

        approvalsChip = chipButton("Aprobări", "Aprobări în așteptare");
        approvalsChip.setMinHeight(dp(52));
        approvalsChip.setTextColor(EMBER);
        approvalsChip.setBackground(glassBg(999, Color.parseColor("#2A1408"), EMBER));
        LinearLayout.LayoutParams apprLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        apprLp.gravity = Gravity.START;
        approvalsChip.setLayoutParams(apprLp);
        approvalsChip.setOnClickListener(v -> {
            refresh();
            if (chatScroll != null && approvalsBox != null) {
                chatScroll.post(() -> chatScroll.smoothScrollTo(
                        0, Math.max(0, approvalsBox.getTop() - dp(12))));
            }
        });
        hero.addView(approvalsChip);
        stagger(new View[]{avatar, greet, question, approvalsChip});

        heroStateView = text("Se conectează la PC…", 16, MUTED, false);
        heroStateView.setGravity(Gravity.CENTER);
        heroStateView.setPadding(dp(16), dp(18), dp(16), 0);
        hero.addView(heroStateView);
        heroSubView = text("", 15, GRAY, false);
        heroSubView.setGravity(Gravity.CENTER);
        heroSubView.setPadding(dp(16), dp(4), dp(16), 0);
        hero.addView(heroSubView);
        // Spatiu gol ca in referinta: cardurile incep sub fold, la scroll.
        View heroSpacer = new View(this);
        heroSpacer.setLayoutParams(new LinearLayout.LayoutParams(dp(1), dp(96)));
        hero.addView(heroSpacer);

        chatCol.addView(hero);

        missionConvView = text("Conversație activă: —", 15, MUTED, false);
        missionConvView.setVisibility(View.GONE);
        chatCol.addView(missionConvView);

        // Conversații: colapsabil în Chat (listă, comutare, nouă)
        final Button conversationsToggle = bigButton("Conversații", false);
        setChevron(conversationsToggle, false);
        conversationsToggle.setVisibility(View.GONE);
        chatCol.addView(conversationsToggle);
        conversationsPanel = new LinearLayout(this);
        conversationsPanel.setOrientation(LinearLayout.VERTICAL);
        conversationsPanel.setVisibility(View.GONE);
        conversationsBox = new LinearLayout(this);
        conversationsBox.setOrientation(LinearLayout.VERTICAL);
        conversationsPanel.addView(conversationsBox);
        newConversationField = field("Titlu conversație nouă (opțional)", "");
        conversationsPanel.addView(newConversationField);
        Button newConversation = bigButton("Conversație nouă", true);
        newConversation.setOnClickListener(v -> createConversation());
        conversationsPanel.addView(newConversation);
        chatCol.addView(conversationsPanel);
        conversationsToggle.setOnClickListener(v -> {
            boolean open = conversationsPanel.getVisibility() != View.VISIBLE;
            conversationsPanel.setVisibility(open ? View.VISIBLE : View.GONE);
            setChevron(conversationsToggle, open);
        });

        // Aprobări în așteptare: carduri de decizie, chiar în Chat
        approvalsBox = new LinearLayout(this);
        approvalsBox.setOrientation(LinearLayout.VERTICAL);
        chatCol.addView(approvalsBox);


        // Istoricul conversației active, ca bule
        conversationHistoryBox = new LinearLayout(this);
        conversationHistoryBox.setOrientation(LinearLayout.VERTICAL);
        chatCol.addView(conversationHistoryBox);

        // Răspunsul live (SSE) + starea FSM, vizibile în Chat
        streamCard = itemCard();
        streamTitleView = eyebrow("HADES", GOLD_LIGHT);
        streamCard.addView(streamTitleView);
        streamStateView = text("stream: se conectează…", 14, GOLD_LIGHT, false);
        streamCard.addView(streamStateView);
        streamAnswerView = text("Răspunsul live apare aici, pe măsură ce Hades scrie.",
                17, MUTED, false);
        streamCard.addView(streamAnswerView);
        streamLogView = text("", 14, MUTED, false);
        streamCard.addView(streamLogView);
        chatCol.addView(streamCard);
        chatCol.addView(text(
                "Scrierile cer aprobarea ta aici, cu digest. Restul rulează singur în buclă.",
                14, MUTED, false));

        chatScroll = scrollPanel(chatCol);
        chatScroll.setLayoutParams(new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        chatPanel.addView(chatScroll);

        // Misiunile trimise din app + starea recuperată pe ID: deasupra
        // composerului, vizibile fără scroll când există ceva neterminat
        // sau recent încheiat (altfel cutia e goală și nu ocupă spațiu).
        operationsBox = new LinearLayout(this);
        operationsBox.setOrientation(LinearLayout.VERTICAL);
        chatPanel.addView(operationsBox);

        // Chips de actiuni reale, derulare orizontala ca in referinta.
        HorizontalScrollView chipsScroll = new HorizontalScrollView(this);
        chipsScroll.setHorizontalScrollBarEnabled(false);
        LinearLayout chipsBar = new LinearLayout(this);
        chipsBar.setOrientation(LinearLayout.HORIZONTAL);
        chipsBar.setPadding(dp(12), dp(6), dp(12), dp(8));
        String[][] chipDefs = {
                {"PC-ul meu · deschide", "Deschide vederea PC-ului"},
                {"Obiective · vezi", "Vezi obiectivele"},
                {"Feed · noutăți", "Ce a pregătit Hades"},
                {"Memorie · propuneri", "Propuneri de memorie"},
                {"Actualizare · verifică", "Verifică actualizarea"},
        };
        for (int i = 0; i < chipDefs.length; i++) {
            final int idx = i;
            Button c = chipButton(chipDefs[i][0], chipDefs[i][1]);
            c.setMinHeight(dp(52));
            c.setTextSize(15);
            c.setTypeface(Typeface.DEFAULT);
            int[] chipIcons = {R.drawable.ic_monitor, R.drawable.ic_target,
                    R.drawable.ic_feed, R.drawable.ic_brain, R.drawable.ic_refresh};
            android.graphics.drawable.Drawable ci = getDrawable(chipIcons[idx]);
            if (ci != null) {
                ci.setBounds(0, 0, dp(20), dp(20));
                c.setCompoundDrawables(ci, null, null, null);
                c.setCompoundDrawablePadding(dp(10));
            }
            LinearLayout.LayoutParams clp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.WRAP_CONTENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            clp.setMargins(dp(4), 0, dp(4), 0);
            c.setLayoutParams(clp);
            c.setPadding(dp(20), dp(10), dp(20), dp(10));
            c.setBackground(glassBg(999, Color.argb(255, 33, 33, 33),
                    Color.parseColor("#2F2F2F")));
            c.setOnClickListener(v -> {
                if (idx == 0) openPc();
                else if (idx == 1) showTab(2);
                else if (idx == 2 || idx == 3) showTab(1);
                else { openMore(MORE_UPDATE); checkUpdate(true); }
            });
            chipsBar.addView(c);
        }
        chipsScroll.addView(chipsBar);
        chatPanel.addView(chipsScroll);

        // Composer pastila: + in interior, camp transparent, voce mare dreapta.
        LinearLayout composer = new LinearLayout(this);
        composer.setOrientation(LinearLayout.HORIZONTAL);
        composer.setGravity(Gravity.CENTER_VERTICAL);
        composer.setBackground(glassBg(999, Color.argb(255, 33, 33, 33),
                Color.parseColor("#2F2F2F")));
        LinearLayout.LayoutParams composerLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
        composerLp.setMargins(dp(12), dp(2), dp(12), dp(12));
        composer.setLayoutParams(composerLp);
        composer.setPadding(dp(6), dp(6), dp(6), dp(6));
        // + deschide panoul de conversații (listă + conversație nouă), ca la Poki.
        android.widget.ImageButton plus = iconButton(R.drawable.ic_plus, false, "Conversații și conversație nouă");
        plus.setLayoutParams(new LinearLayout.LayoutParams(dp(48), dp(48)));
        plus.setOnClickListener(v -> {
            boolean open = conversationsPanel.getVisibility() != View.VISIBLE;
            conversationsPanel.setVisibility(open ? View.VISIBLE : View.GONE);
            setChevron(conversationsToggle, open);
            if (open && chatScroll != null) {
                chatScroll.post(() -> chatScroll.smoothScrollTo(
                        0, Math.max(0, conversationsToggle.getTop() - dp(12))));
            }
        });
        composer.addView(plus);
        missionField = field("Scrie-i lui Hades…", "");
        missionField.setMaxLines(4);
        LinearLayout.LayoutParams missionLp = new LinearLayout.LayoutParams(
                0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
        missionLp.setMargins(dp(8), 0, dp(8), 0);
        missionField.setLayoutParams(missionLp);
        missionField.setBackgroundColor(Color.TRANSPARENT);
        composer.addView(missionField);
        android.widget.ImageButton micIcon = iconButton(R.drawable.ic_mic, false, "Dictează misiunea (română)");
        micIcon.setBackgroundColor(Color.TRANSPARENT);
        micIcon.setLayoutParams(new LinearLayout.LayoutParams(dp(48), dp(48)));
        micIcon.setOnClickListener(v -> startVoice(REQ_VOICE_MISSION));
        composer.addView(micIcon);
        android.widget.ImageButton send = iconButton(R.drawable.ic_arrow_up, true, "Trimite misiunea");
        send.setLayoutParams(new LinearLayout.LayoutParams(dp(48), dp(48)));
        send.setOnClickListener(v -> sendMission());
        composer.addView(send);
        chatPanel.addView(composer);
        tabPanels[0] = chatPanel;
        content.addView(chatPanel, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        // ================= FEED =================
        LinearLayout feedCol = panelColumn();
        feedCol.addView(pageTitle("Feed"));
        feedCol.addView(pageSub("Ce a pregătit Hades pentru tine, cu sursă și timp."));
        feedBox = new LinearLayout(this);
        feedBox.setOrientation(LinearLayout.VERTICAL);
        feedCol.addView(feedBox);
        feedCol.addView(sectionTitle("Propuneri de memorie"));
        feedCol.addView(sectionSub(
                "Propuneri în așteptare — decizia se dă prin poartă, cu digest."));
        memoryBox = new LinearLayout(this);
        memoryBox.setOrientation(LinearLayout.VERTICAL);
        feedCol.addView(memoryBox);
        tabPanels[1] = scrollPanel(feedCol);
        content.addView(tabPanels[1], new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        // ================= GOALS =================
        LinearLayout goalsCol = panelColumn();
        goalsCol.addView(pageTitle("Obiective"));
        goalsCol.addView(pageSub("Obiectivele tale și joburile recurente."));
        goalsBox = new LinearLayout(this);
        goalsBox.setOrientation(LinearLayout.VERTICAL);
        goalsCol.addView(goalsBox);
        LinearLayout addGoalCard = card();
        goalField = field("Obiectiv nou…", "");
        addGoalCard.addView(goalField);
        Button addGoal = bigButton("Adaugă obiectivul", true);
        addGoal.setOnClickListener(v -> addGoal());
        addGoalCard.addView(addGoal);
        goalsCol.addView(addGoalCard);

        goalsCol.addView(sectionTitle("Joburi recurente"));
        goalsCol.addView(sectionSub(
                "Crearea trece prin poartă: apare ca aprobare în Chat, cu textul exact "
                        + "și digest. Abia după Aprob devine job real. "
                        + "Activarea/dezactivarea unui job existent e directă."));
        jobsBox = new LinearLayout(this);
        jobsBox.setOrientation(LinearLayout.VERTICAL);
        goalsCol.addView(jobsBox);
        LinearLayout addJobCard = card();
        jobTitleField = field("Titlu job…", "");
        addJobCard.addView(jobTitleField);
        jobMissionField = field("Misiunea jobului…", "");
        jobMissionField.setMinLines(2);
        addJobCard.addView(jobMissionField);
        jobIntervalField = field("Interval (minute)", "60");
        jobIntervalField.setInputType(InputType.TYPE_CLASS_NUMBER);
        addJobCard.addView(jobIntervalField);
        Button addJob = bigButton("Propune jobul (cere aprobare)", false);
        addJob.setOnClickListener(v -> createJob());
        addJobCard.addView(addJob);
        goalsCol.addView(addJobCard);
        tabPanels[2] = scrollPanel(goalsCol);
        content.addView(tabPanels[2], new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        // ================= MAI MULT =================
        LinearLayout moreCol = panelColumn(); // hub; paginile de detaliu sunt separate
        moreCol.addView(pageTitle("Mai mult"));
        moreCol.addView(pageSub("gardianul memoriei și al porților"));
        LinearLayout updateCol = subPage(MORE_UPDATE, "Actualizare");
        LinearLayout identityCol = subPage(MORE_IDENTITY, "Identitate și agent");
        LinearLayout artifactsCol = subPage(MORE_ARTIFACTS, "Artefacte");
        LinearLayout statusCol = subPage(MORE_STATUS, "Stare și istoric");
        LinearLayout handsCol = subPage(MORE_HANDS, "Mâini");
        LinearLayout captureCol = subPage(MORE_CAPTURE, "Captură și outbox");
        LinearLayout connectCol = subPage(MORE_CONNECT, "Conectare și adrese");

        // Actualizare din aplicație: manifest + APK de pe core (tailnet, token),
        // SHA-256 verificat înainte de instalare, instalare doar la apăsarea ta.
        updateCol.addView(sectionSub(
                "Versiune nouă de pe core-ul tău, fără adb și fără cablu. "
                        + "Nimic nu se instalează fără apăsarea ta."));
        LinearLayout updateCard = card();
        updateCard.addView(text(
                "Versiune instalată: v" + Updater.localVersionName(this)
                        + " (versionCode " + Updater.localVersionCode(this) + ")",
                17, TEXT, true));
        updateStatusView = text(
                Status.paired(this)
                        ? "Verific la pornire; poți verifica și manual."
                        : "Telefon neconectat — conectează-l ca să primești update-uri.",
                16, MUTED, false);
        updateCard.addView(updateStatusView);
        updateCardBox = new LinearLayout(this);
        updateCardBox.setOrientation(LinearLayout.VERTICAL);
        updateCard.addView(updateCardBox);
        updateProgress = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        updateProgress.setMax(100);
        updateProgress.setVisibility(View.GONE);
        LinearLayout.LayoutParams progressLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(14));
        progressLp.setMargins(0, dp(8), 0, dp(8));
        updateProgress.setLayoutParams(progressLp);
        updateCard.addView(updateProgress);
        checkUpdateBtn = bigButton("Verifică update", false);
        checkUpdateBtn.setOnClickListener(v -> checkUpdate(true));
        updateCard.addView(checkUpdateBtn);
        updateCard.addView(text(
                "Descărcarea stă în cache-ul app-ului și se verifică SHA-256 înainte "
                        + "de instalare; hash greșit = fișier șters. Downgrade-ul e refuzat.",
                14, MUTED, false));
        updateCol.addView(updateCard);

        // Identitate + setări agent (schimbarea trece prin poartă)
        identityBox = new LinearLayout(this);
        identityBox.setOrientation(LinearLayout.VERTICAL);
        identityCol.addView(identityBox);
        LinearLayout agentSettings = card();
        agentSettings.addView(cardTitle("Setări agent"));
        budgetField = field("Buget zilnic tokeni", "");
        budgetField.setInputType(InputType.TYPE_CLASS_NUMBER);
        agentSettings.addView(budgetField);
        tierField = field("Tier implicit (internal/confidential/secret)", "");
        agentSettings.addView(tierField);
        Button proposeSettings = bigButton("Propune setările (cere aprobare)", false);
        proposeSettings.setOnClickListener(v -> proposeSettings());
        agentSettings.addView(proposeSettings);
        agentSettings.addView(text(
                "Schimbarea bugetului/tier-ului e aprobare cu digest în Chat, nu efect direct.",
                14, MUTED, false));
        identityCol.addView(agentSettings);

        // Artefacte: carduri/pagini generate de core, deschise izolat
        artifactsCol.addView(sectionSub("Carduri generate de Hades, deschise fără token în WebView izolat."));
        artifactsBox = new LinearLayout(this);
        artifactsBox.setOrientation(LinearLayout.VERTICAL);
        artifactsCol.addView(artifactsBox);

        statusCol.addView(sectionTitle("Acum"));
        statusBox = new LinearLayout(this);
        statusBox.setOrientation(LinearLayout.VERTICAL);
        statusCol.addView(statusBox);

        statusCol.addView(sectionTitle("Istoric"));
        historyBox = new LinearLayout(this);
        historyBox.setOrientation(LinearLayout.VERTICAL);
        statusCol.addView(historyBox);

        // Mâini S20: citire ecran + tap doar ca propunere aprobată prin poartă
        LinearLayout handsCard = card();
        handsCard.addView(cardTitle("Mâini (accesibilitate)"));
        handsStatusView = text("", 16, TEXT, false);
        handsCard.addView(handsStatusView);
        Button handsSettings = bigButton("Activează mâinile (setări Android)", false);
        handsSettings.setOnClickListener(v -> {
            try {
                startActivity(new Intent(Settings.ACTION_ACCESSIBILITY_SETTINGS));
            } catch (Exception e) {
                toast("Nu pot deschide setările de accesibilitate");
            }
        });
        handsCard.addView(handsSettings);
        recipientField = field("Destinatar exact (pentru Send/Pay/Delete)", "");
        handsCard.addView(recipientField);
        payloadField = field("Text exact de trimis/plătit/șters", "");
        payloadField.setMinLines(2);
        handsCard.addView(payloadField);
        handsCard.addView(text(
                "Gate mâini: la execuție ecranul se recitește și se revalidează "
                        + "destinatarul + textul + efectul față de aprobare. "
                        + "Orice diferență invalidează aprobarea și cere una nouă — "
                        + "nimic nu pleacă pe aprobare veche.",
                14, MUTED, false));
        Button readScreen = bigButton("Citește ecranul și trimite core-ului", false);
        readScreen.setOnClickListener(v -> readScreenAndSend());
        handsCard.addView(readScreen);
        handsElementsBox = new LinearLayout(this);
        handsElementsBox.setOrientation(LinearLayout.VERTICAL);
        handsCard.addView(handsElementsBox);
        Button killHands = bigButton("Oprește mâinile (kill-switch)", false);
        killHands.setOnClickListener(v -> {
            HadesAccessibilityService svc = HadesAccessibilityService.instance;
            if (svc != null) svc.killSwitch();
            Status.prefs(this).edit().putBoolean("hands_enabled", false).apply();
            toast("Mâini oprite");
            updateHandsUi();
        });
        handsCard.addView(killHands);
        handsCard.addView(text(
                "Serviciul pornește doar manual, din setările Android. Citește textul ecranului "
                        + "(parolele mascate) și îl trimite doar core-ului tău. Tap-ul nu se execută "
                        + "niciodată singur: e propunere, o aprobi cu digest, abia apoi se mișcă.",
                14, MUTED, false));
        handsCol.addView(handsCard);

        // „Deschide PC-ul” e acum rând în hub; „Reîmprospătează” stă sus în Stare.
        Button refresh = bigButton("Reîmprospătează", false);
        refresh.setOnClickListener(v -> refresh());
        statusCol.addView(refresh, 1);

        // Captură rapidă → outbox local
        LinearLayout captureCard = card();
        captureCard.addView(cardTitle("Captură rapidă"));
        captureField = field("Scrie sau dictează…", "");
        captureField.setMinLines(2);
        captureCard.addView(captureField);
        Button voice = bigButton("Microfon (română)", false);
        voice.setOnClickListener(v -> startVoice(REQ_VOICE));
        captureCard.addView(voice);
        Button save = bigButton("Salvează în outbox", false);
        save.setOnClickListener(v -> saveCapture());
        captureCard.addView(save);
        captureCard.addView(text(
                "Captura stă local în outbox, apoi se trimite core-ului ca propunere de "
                        + "memorie (butonul de sincronizare sau reîmprospătarea, cu pairing). "
                        + "Aprobarea rămâne la tine, prin poartă — nimic nu intră direct în memorie.",
                14, MUTED, false));
        captureCol.addView(captureCard);

        LinearLayout outboxCard = card();
        outboxCard.addView(cardTitle("Outbox"));
        Button syncOutbox = bigButton("Sincronizează outbox", true);
        syncOutbox.setOnClickListener(v -> syncOutboxManual());
        outboxCard.addView(syncOutbox);
        outboxCard.addView(text(
                "În așteptare · trimis ca propunere · eșuat (se reîncearcă la sincronizare). "
                        + "Tap = copiază · apăsare lungă = șterge",
                14, MUTED, false));
        outboxBox = new LinearLayout(this);
        outboxBox.setOrientation(LinearLayout.VERTICAL);
        outboxCard.addView(outboxBox);
        captureCol.addView(outboxCard);

        // Setări + pairing
        LinearLayout settings = card();
        settings.addView(cardTitle("Adrese"));
        settings.addView(text("URL status", 15, MUTED, true));
        statusUrlField = field("http://…/status.json", Status.statusUrl(this));
        settings.addView(statusUrlField);
        settings.addView(text("URL PC", 15, MUTED, true));
        pcUrlField = field("http://…/pc.html", Status.pcUrl(this));
        settings.addView(pcUrlField);
        Button saveSettings = bigButton("Salvează setările", false);
        saveSettings.setOnClickListener(v -> {
            Status.prefs(this).edit()
                    .putString("status_url", statusUrlField.getText().toString().trim())
                    .putString("pc_url", pcUrlField.getText().toString().trim())
                    .apply();
            toast("Setări salvate");
            refresh();
        });
        settings.addView(saveSettings);

        settings.addView(cardTitle("Pairing cu core-ul"));
        pairStatusView = text("", 16, TEXT, false);
        settings.addView(pairStatusView);
        pairCodeField = field("Cod pairing (8 cifre, de pe PC)", "");
        pairCodeField.setInputType(InputType.TYPE_CLASS_NUMBER);
        settings.addView(pairCodeField);
        Button connect = bigButton("Conectează", false);
        connect.setOnClickListener(v -> pair());
        settings.addView(connect);
        disconnectBtn = bigButton("Deconectează (șterge tokenul)", false);
        disconnectBtn.setOnClickListener(v -> {
            Status.clearPairing(this);
            updatePairUi();
            toast("Token șters — telefonul e deconectat");
            refresh();
        });
        settings.addView(disconnectBtn);
        settings.addView(text(
                "Codul one-time se citește de pe PC, din data/pairing-code.txt. "
                        + "Tokenul primit rămâne doar pe telefon și nu se afișează.",
                14, MUTED, false));
        connectCol.addView(settings);
        updatePairUi();

        moreCol.addView(sectionTitle("Hades"));
        moreCol.addView(hubRow(R.drawable.ic_brain, "Identitate și agent",
                "Model, buget zilnic și tier", MORE_IDENTITY));
        moreCol.addView(hubRow(R.drawable.ic_cube, "Artefacte",
                "Carduri generate de Hades", MORE_ARTIFACTS));
        moreCol.addView(hubRow(R.drawable.ic_wave, "Stare și istoric",
                "Se verifică…", MORE_STATUS));
        moreCol.addView(sectionTitle("Pe telefon"));
        moreCol.addView(hubRow(R.drawable.ic_pointer, "Mâini", "…", MORE_HANDS));
        moreCol.addView(hubRow(R.drawable.ic_inbox, "Captură și outbox", "…", MORE_CAPTURE));
        moreCol.addView(hubRow(R.drawable.ic_monitor, "PC-ul meu",
                "Deschide ecranul PC-ului în aplicație", MORE_PC));
        moreCol.addView(sectionTitle("Aplicație"));
        moreCol.addView(hubRow(R.drawable.ic_link, "Conectare și adrese", "…", MORE_CONNECT));
        moreCol.addView(hubRow(R.drawable.ic_refresh, "Actualizare", "…", MORE_UPDATE));

        moreCol.addView(sectionTitle("Browser"));
        moreCol.addView(sectionSub("Browser HTTPS static, separat de WebView-ul PC; trimiterea ecranului cere o acțiune explicită."));
        LinearLayout browserCard = card();
        Button openBrowser = bigButton("Deschide Browser", false);
        openBrowser.setOnClickListener(v -> startActivity(
                new Intent(this, BrowserActivity.class)));
        browserCard.addView(openBrowser);
        browserCard.addView(text(
                "JavaScript, cookie-urile, loginul și formularele sunt dezactivate. DNS-ul nu este fixat la socket; evită pagini nesigure pe rețele sensibile.",
                16, MUTED, false));
        moreCol.addView(browserCard);

        // Mod Oboseală (v0.29): toggle cu expirare 4h, stare în prefs;
        // formatarea răspunsului e în core response-style.ts.
        moreCol.addView(sectionTitle("Mod Oboseală"));
        moreCol.addView(sectionSub(
                "Răspunsuri în 3 rânduri: concluzie, cifra-cheie, pasul următor. Detaliul pliat."));
        LinearLayout fatigueCard = card();
        TextView fatigueState = text("", 16, MUTED, false);
        Button fatigueToggle = bigButton("", false);
        Runnable fatigueRefresh = () -> {
            long until = Status.prefs(this).getLong("fatigue_until", 0);
            boolean active = until > System.currentTimeMillis();
            FatigueModeCard.View fv = FatigueModeCard.from(active, null, false);
            fatigueToggle.setText(fv.toggleLabel);
            fatigueState.setText(active
                    ? "Pornit · expiră la " + new java.text.SimpleDateFormat("HH:mm")
                            .format(new java.util.Date(until))
                    : "Oprit · răspunsuri normale");
        };
        fatigueToggle.setOnClickListener(v -> {
            long until = Status.prefs(this).getLong("fatigue_until", 0);
            boolean active = until > System.currentTimeMillis();
            Status.prefs(this).edit().putLong("fatigue_until",
                    active ? 0 : System.currentTimeMillis() + 4L * 60 * 60 * 1000).apply();
            fatigueRefresh.run();
        });
        fatigueCard.addView(fatigueState);
        fatigueCard.addView(fatigueToggle);
        fatigueRefresh.run();
        moreCol.addView(fatigueCard);

        // Share-sheet (v0.29): ce a venit prin Share din alte app-uri stă
        // în coada locală pending_shares; dedup/curățare în core share-intake.ts.
        moreCol.addView(sectionTitle("Share primit"));
        LinearLayout shareCard = card();
        String shareQueue = getSharedPreferences(ShareActivity.PREFS, MODE_PRIVATE)
                .getString(ShareActivity.KEY_QUEUE, "");
        if (shareQueue == null || shareQueue.isEmpty()) {
            shareCard.addView(text("Nimic primit încă. Share → Trimite la Hades, din orice app.",
                    16, MUTED, false));
        } else {
            String[] records = shareQueue.split(ShareActivity.REC);
            shareCard.addView(text(records.length + " în coada locală", 16, TEXT, true));
            String[] parts = records[records.length - 1].split(ShareActivity.SEP, -1);
            ShareIntakeCard.View sv = ShareIntakeCard.from(
                    parts.length > 0 ? parts[0] : "",
                    parts.length > 1 ? parts[1] : "",
                    parts.length > 2 ? parts[2] : "", "", 1);
            if (!sv.line.isEmpty()) shareCard.addView(text(sv.chip + " · " + sv.line, 15, MUTED, false));
            for (String d : sv.detailLines) shareCard.addView(text(d, 15, MUTED, false));
        }
        moreCol.addView(shareCard);

        moreCol.addView(sectionTitle("PRoot Shell"));
        moreCol.addView(sectionSub(
                "Shell Linux local în Alpine, stocat în spațiul privat al aplicației și disponibil pe ARM64."));
        LinearLayout prootShellCard = card();
        Button openProotShell = bigButton("Deschide shell-ul Linux", false);
        openProotShell.setOnClickListener(v -> startActivity(
                new Intent(this, PRootShellActivity.class)));
        prootShellCard.addView(openProotShell);
        prootShellCard.addView(text(
                "PRoot simulează UID 0 în Linux; nu oferă root Android. Niciun folder de stocare Android nu este montat; "
                        + "sunt legate doar /dev, /proc și /sys. "
                        + "Shell-ul poate folosi rețeaua aplicației.",
                16, MUTED, false));
        prootShellCard.addView(text(
                "Această primă versiune nu are PTY: vi/top și Ctrl-C nu sunt disponibile.",
                16, MUTED, false));
        moreCol.addView(prootShellCard);
        TextView footer = text("Hades v" + Updater.localVersionName(this)
                + " · Android întâi · creierul pe laptop", 14, GRAY, false);
        footer.setPadding(0, dp(22), 0, 0);
        moreCol.addView(footer);
        tabPanels[3] = buildMoreHost(moreCol);
        refreshMoreHub();
        content.addView(tabPanels[3], new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));

        // Navigație jos: Chat / Feed / Goals / Mai mult
        mainRoot.addView(divider());
        LinearLayout nav = new LinearLayout(this);
        nav.setOrientation(LinearLayout.HORIZONTAL);
        nav.setGravity(Gravity.CENTER_VERTICAL);
        nav.setBackgroundColor(Color.parseColor("#000000"));
        nav.setPadding(dp(8), dp(6), dp(8), dp(10));
        navButtons[0] = navButton("", "Hades", 0);
        navButtons[1] = navButton("", "Feed", 1);
        navButtons[2] = navButton("", "Obiective", 2);
        navButtons[3] = navButton("", "Mai mult", 3);
        for (Button b : navButtons) nav.addView(b);
        // Înălțime fixă: conținutul cu weight nu are voie să strângă nav-ul
        // sub ținta tactilă (măsurat 45,7dp pe S20 fără asta).
        mainRoot.addView(nav, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(80)));

        showTab(0);
    }

    // ---------- status ----------

    private void refresh() {
        refresh(true);
    }

    private void refresh(boolean autoSyncOutbox) {
        if (refreshing) return;
        refreshing = true;
        new Thread(() -> {
            JSONObject fresh = Status.fetch(this);
            // Istoricul și memoria cer token; fără pairing nu le cerem deloc.
            String eventsResult = Status.paired(this) ? Status.get(this, "/events?n=50") : null;
            String memoryResult = Status.paired(this) ? Status.get(this, "/memory") : null;
            String conversationsResult = Status.paired(this) ? Status.get(this, "/conversations") : null;
            String goalsResult = Status.paired(this) ? Status.get(this, "/goals") : null;
            String jobsResult = Status.paired(this) ? Status.get(this, "/jobs") : null;
            String feedResult = Status.paired(this) ? Status.get(this, "/feed") : null;
            String artifactsResult = Status.paired(this) ? Status.get(this, "/artifacts") : null;
            String identityResult = Status.paired(this) ? Status.get(this, "/identity") : null;
            // Outbox-ul se încearcă automat la refresh, doar cu token. Dacă a
            // plecat ceva, recitim propunerile ca să apară imediat în listă.
            SyncResult sync = null;
            if (autoSyncOutbox && Status.paired(this)) {
                sync = syncOutboxBlocking();
                if (sync != null && sync.sent > 0) {
                    memoryResult = Status.get(this, "/memory");
                }
            }
            final String mem = memoryResult;
            final SyncResult syncResult = sync;
            runOnUiThread(() -> {
                refreshing = false;
                if (fresh != null) {
                    render(fresh, true);
                    reconcileOperations();
                } else {
                    JSONObject cache = Status.cached(this);
                    render(cache, false);
                }
                renderHistory(eventsResult);
                renderMemoryProposals(mem);
                renderConversations(conversationsResult);
                renderGoals(goalsResult);
                renderJobs(jobsResult);
                renderFeed(feedResult);
                renderArtifacts(artifactsResult);
                renderIdentity(identityResult);
                renderOutbox();
                if (syncResult != null && syncResult.sent > 0) {
                    toast(syncResult.sent == 1
                            ? "Outbox: 1 captură trimisă ca propunere de memorie"
                            : "Outbox: " + syncResult.sent + " capturi trimise ca propuneri de memorie");
                }
            });
        }).start();
    }

    /** Mesaj cinstit pentru răspunsul core-ului; 401 = token invalid/revocat. */
    private String coreError(String result) {
        if (result != null && result.startsWith("401")) {
            return "token invalid/revocat — refă pairing-ul";
        }
        return "Core: " + result;
    }

    /** Starea misiunii in romana simpla; FSM-ul brut ramane in Mai mult > Stare. */
    private String heroPlainState(String loopState, String state) {
        switch (loopState) {
            case "DONE": return "Ultima misiune încheiată";
            case "RUN": case "BUILD": return "Lucrează acum";
            case "RESPOND": return "Îți răspunde acum";
            case "": return state.isEmpty() ? "În așteptare" : state;
            default: return "Lucrează acum";
        }
    }

    private void render(JSONObject json, boolean fetchOk) {
        statusBox.removeAllViews();
        LinearLayout c = card();

        String badge = Status.badge(fetchOk, json);
        int badgeColor = "LIVE".equals(badge) ? GREEN : ("STALE".equals(badge) ? GOLD_LIGHT : RED);
        lastBadgeText = badge;
        refreshMoreHub();
        if (headerBadgeView != null) {
            headerBadgeView.setText("● " + badge);
            headerBadgeView.setTextColor(badgeColor);
        }
        if (approvalsBox != null) approvalsBox.removeAllViews();
        TextView badgeView = text("● " + badge, 18, badgeColor, true);
        c.addView(badgeView);

        if (json == null) {
            if (heroStateView != null) {
                heroStateView.setText("● " + badge + " · fără status");
                heroStateView.setTextColor(badgeColor);
            }
            if (heroSubView != null) {
                heroSubView.setText("Nu ajung la core. Verifică Tailscale pe telefon.");
            }
            c.addView(text("Nu ajung la status. Verifică Tailscale pe telefon și URL-ul din setări.",
                    16, TEXT, false));
            statusBox.addView(c);
            return;
        }

        String state = json.optString("state", "");
        c.addView(text(state.isEmpty() ? "Stare necunoscută" : state, 19, TEXT, false));

        String mission = json.isNull("mission") ? "" : json.optString("mission", "");
        c.addView(text(mission.isEmpty() ? "Nicio misiune activă" : "Misiune: " + mission,
                17, TEXT, true));

        c.addView(text(Status.agoText(Status.updatedAtMs(json))
                + (fetchOk ? "" : " · din cache, fetch-ul a picat"), 14, MUTED, false));

        // Banda FSM loop-v8
        c.addView(text("Bucla loop-v8", 16, MUTED, true));
        String loopState = json.optString("loop_state", "").trim().toUpperCase(Locale.US);
        c.addView(fsmStrip(loopState));
        if (loopState.isEmpty()) {
            c.addView(text("loop_state lipsește din status", 14, MUTED, false));
        }

        // Ecran principal: starea misiunii in romana simpla. FSM-ul complet
        // ramane in Mai mult > Stare; aici nu se repeta insigna din antet.
        if (heroStateView != null) {
            heroStateView.setText(heroPlainState(loopState, state));
            heroStateView.setTextColor(MUTED);
        }
        if (heroSubView != null) {
            heroSubView.setText(mission.isEmpty()
                    ? "Nicio misiune activă."
                    : "Misiune: " + mission);
        }

        // Ultimul rezultat real al buclei, dacă există
        JSONObject lastResult = json.optJSONObject("last_result");
        if (lastResult != null && !lastResult.optString("text", "").isEmpty()) {
            c.addView(text("Ultimul rezultat", 16, MUTED, true));
            c.addView(text(lastResult.optString("text", ""), 16, TEXT, false));
            String stop = lastResult.optString("stopReason", "");
            if (!stop.isEmpty()) {
                c.addView(text("stopReason: " + stop
                        + " · tokeni: " + lastResult.optLong("totalTokens", 0), 14, MUTED, false));
            }
        }

        // Health memorie + tokeni/buget — compact, doar ce dă statusul
        StringBuilder extra = new StringBuilder();
        JSONObject memoryHealth = json.optJSONObject("memory");
        if (memoryHealth != null) {
            extra.append("Memorie: health ").append(memoryHealth.optInt("overall", -1)).append("/100")
                    .append(" · ").append(memoryHealth.optInt("total", 0)).append(" amintiri")
                    .append(" · ").append(memoryHealth.optInt("proposals_pending", 0)).append(" propuneri")
                    .append(" · ").append(memoryHealth.optInt("duplicates", 0)).append(" duplicate")
                    .append(" · ").append(memoryHealth.optInt("contradictions", 0)).append(" contradicții")
                    .append(" · ").append(memoryHealth.optInt("stale", 0)).append(" stinse\n");
        }
        JSONObject tokens = json.optJSONObject("tokens");
        if (tokens != null) {
            extra.append("Tokeni cumulați: ").append(tokens.optLong("total", 0));
            if (tokens.has("model_calls")) {
                extra.append(" · apeluri model: ").append(tokens.optLong("model_calls", 0));
            }
            extra.append('\n');
        } else if (json.has("tokens") && !json.isNull("tokens")) {
            extra.append("Tokeni cumulați: ").append(compact(json.opt("tokens"))).append('\n');
        }
        JSONObject budget = json.optJSONObject("budget");
        if (budget != null) {
            extra.append("Buget: ").append(budget.optLong("used", 0))
                    .append('/').append(budget.optLong("limit", 0)).append(" tokeni\n");
        } else if (json.has("budget") && !json.isNull("budget")) {
            extra.append("Buget per tură: ").append(compact(json.opt("budget"))).append('\n');
        }
        if (json.has("self") && !json.isNull("self")) {
            extra.append("SELF: ").append(compact(json.opt("self"))).append('\n');
        }
        if (extra.length() > 0) {
            c.addView(text(extra.toString().trim(), 15, TEXT, false));
        }

        // Aprobări: statusul public dă doar id/tool/rezumat/expirare, FĂRĂ digest.
        // Textul exact + digestul vin autentificat din GET /approvals/:id.
        // Cardurile de decizie trăiesc în Chat; aici rămâne doar numărătoarea.
        JSONArray approvals = json.optJSONArray("approvals");
        int n = approvals == null ? 0 : approvals.length();
        if (approvalsChip != null) {
            if (n == 0) {
                approvalsChip.setVisibility(View.GONE);
            } else {
                approvalsChip.setVisibility(View.VISIBLE);
                approvalsChip.setText(n == 1
                        ? "●  O aprobare așteaptă decizia ta"
                        : "●  " + n + " aprobări așteaptă decizia ta");
                approvalsChip.setTextColor(TEXT);
                approvalsChip.setBackground(glassBg(999, Color.argb(255, 33, 33, 33),
                        Color.parseColor("#414141")));
            }
        }
        c.addView(text("Aprobări în așteptare: " + n, 18, TEXT, true));
        if (n == 0) {
            c.addView(text("Nimic de aprobat acum.", 16, MUTED, false));
        } else {
            c.addView(text("Cardurile de aprobare sunt în Chat.", 15, MUTED, false));
            if (approvalsBox != null) {
                                for (int i = 0; i < n; i++) {
                    JSONObject o = approvals.optJSONObject(i);
                    LinearLayout a = itemCard();
                    if (o == null) {
                        a.addView(text(String.valueOf(approvals.opt(i)), 16, TEXT, false));
                        approvalsBox.addView(a);
                        continue;
                    }
                    String tool = o.optString("tool", "");
                    String summary = firstNonEmpty(o.optString("summary"), o.optString("title"),
                            o.optString("description"), tool, "aprobare");
                    a.addView(eyebrow("APROBARE", GOLD));
                    String summaryLabel = ChatDedup.humanApproval(tool, summary);
                    a.addView(text(summaryLabel, 18, TEXT, true));
                    String expires = o.optString("expires_at", "");
                    if (!expires.isEmpty()) {
                        a.addView(text("expiră " + shortTime(expires), 14, MUTED, false));
                    }
                    LinearLayout detailBox = new LinearLayout(this);
                    detailBox.setOrientation(LinearLayout.VERTICAL);
                    a.addView(detailBox);
                    loadApprovalDetail(detailBox, o.optString("id", ""));
                    approvalsBox.addView(a);
                }
                approvalsBox.addView(text(
                        "Digestul leagă aprobarea de exact textul arătat — payload schimbat = refuz, "
                                + "o singură folosire, timeout = refuz.",
                        14, MUTED, false));
            }
        }

        // Servicii
        JSONObject services = json.optJSONObject("services");
        if (services != null && services.length() > 0) {
            c.addView(text("Servicii pe PC", 16, MUTED, true));
            Iterator<String> keys = services.keys();
            while (keys.hasNext()) {
                String k = keys.next();
                Object v = services.opt(k);
                String dot;
                int color;
                if (Boolean.TRUE.equals(v)) { dot = "● "; color = GREEN; }
                else if (Boolean.FALSE.equals(v)) { dot = "● "; color = RED; }
                else { dot = "● "; color = GRAY; }
                TextView line = text(dot + k, 16, TEXT, false);
                line.setTextColor(TEXT);
                // punctul colorat prin span simplu: reconstruim cu două culori
                android.text.SpannableString ss = new android.text.SpannableString(dot + k);
                ss.setSpan(new android.text.style.ForegroundColorSpan(color), 0, 1, 0);
                line.setText(ss);
                c.addView(line);
            }
        }

        // Creier + device-uri, compact
        StringBuilder meta = new StringBuilder();
        JSONObject brain = json.optJSONObject("brain");
        if (brain != null) {
            meta.append("Creier: ").append(brain.optString("name", "?"));
            if (!brain.isNull("facts")) meta.append(" · ").append(brain.opt("facts")).append(" fapte");
            meta.append(brain.optBoolean("healthy", false) ? " · sănătos" : " · nesănătos");
        }
        JSONObject devices = json.optJSONObject("devices");
        if (devices != null && devices.length() > 0) {
            if (meta.length() > 0) meta.append('\n');
            meta.append("Device-uri: ");
            Iterator<String> keys = devices.keys();
            boolean first = true;
            while (keys.hasNext()) {
                String k = keys.next();
                Object v = devices.opt(k);
                if (!first) meta.append(" · ");
                first = false;
                meta.append(k).append(Boolean.TRUE.equals(v) ? " ✓"
                        : Boolean.FALSE.equals(v) ? " ✗" : " ?");
            }
        }
        if (meta.length() > 0) c.addView(text(meta.toString(), 14, MUTED, false));

        statusBox.addView(c);
    }

    // ---------- misiune + aprobare prin core ----------

    private void sendMission() {
        String t = missionField.getText().toString().trim();
        if (t.isEmpty()) {
            toast("Scrie misiunea întâi");
            return;
        }
        if (!Status.paired(this)) {
            needPairing("misiunile cer token");
            return;
        }
        if (!missionSending.compareAndSet(false, true)) {
            toast("Se trimite deja…");
            return;
        }
        // ID persistent ÎNAINTE de POST: dacă răspunsul se pierde sau
        // app-ul moare, la reconectare întrebăm starea pe ID și nu
        // retrimitem orb. Retry cu același text neconfirmat = același ID.
        final OperationRecovery.Record rec;
        synchronized (operationsLock) {
            java.util.List<OperationRecovery.Record> records = loadOperations();
            OperationRecovery.Record reuse = OperationRecovery.findReusable(
                    records, t, activeConversationId);
            if (reuse != null) {
                rec = reuse;
            } else {
                long now = System.currentTimeMillis();
                rec = new OperationRecovery.Record(
                        OperationRecovery.newOperationId(), t,
                        activeConversationId, OperationRecovery.SENDING,
                        false, now, now);
                records.add(rec);
            }
            rec.state = OperationRecovery.SENDING;
            saveOperations(records);
        }
        renderOperations();
        toast("Trimit misiunea…");
        postMission(rec, true);
    }

    /** POST /mission cu operation_id; rezultatul se aplică pe înregistrare. */
    private void postMission(OperationRecovery.Record rec, boolean clearFieldOnOk) {
        new Thread(() -> {
            int code = 0;
            String replayedState = null;
            try {
                JSONObject body = new JSONObject();
                body.put("text", rec.text);
                body.put("operation_id", rec.operationId);
                if (!rec.conversationId.isEmpty()) {
                    body.put("conversation_id", rec.conversationId);
                }
                String result = Status.post(this, "/mission", body);
                code = httpCodeOf(result);
                JSONObject resp = Status.bodyOf(result);
                if (resp != null) replayedState = resp.optString("state", null);
            } catch (Exception ignored) {
                code = 0; // livrare incertă: unknown, verificăm pe ID
            }
            synchronized (operationsLock) {
                java.util.List<OperationRecovery.Record> records = loadOperations();
                for (OperationRecovery.Record r : records) {
                    if (r.operationId.equals(rec.operationId)) {
                        OperationRecovery.applySendResult(
                                r, code, replayedState,
                                System.currentTimeMillis());
                    }
                }
                saveOperations(records);
            }
            missionSending.set(false);
            final int c = code;
            runOnUiThread(() -> {
                if (c == 200 || c == 202) {
                    if (clearFieldOnOk) missionField.setText("");
                    toast("Misiune pornită");
                } else if (c == 409) {
                    toast("Refuzat: același cod cu alt conținut");
                } else if (c == 400 || c == 401 || c == 403) {
                    toast("Nu a ajuns la Hades — verifică pairing-ul");
                } else {
                    toast("Nu știu dacă a ajuns — verific la reconectare, nu trimit dublu");
                }
                renderOperations();
                refreshSoon();
            });
        }).start();
    }

    /** Codul HTTP dintr-un rezultat Status „cod corp"; 0 = rețea. */
    private int httpCodeOf(String result) {
        if (result == null || result.length() < 3) return 0;
        try {
            return Integer.parseInt(result.substring(0, 3));
        } catch (NumberFormatException e) {
            return 0;
        }
    }

    // ---------- registru operații: încărcare / salvare / reconciliere ----------

    private java.util.List<OperationRecovery.Record> loadOperations() {
        java.util.List<OperationRecovery.Record> records =
                OperationRecovery.deserialize(
                        Status.prefs(this).getString("operations_v1", ""));
        OperationRecovery.normalizeOnLoad(records);
        return records;
    }

    private void saveOperations(java.util.List<OperationRecovery.Record> records) {
        Status.prefs(this).edit()
                .putString("operations_v1", OperationRecovery.serialize(
                        OperationRecovery.prune(records)))
                .apply();
    }

    /**
     * La reconectare: pentru fiecare operație neterminată întrebăm
     * GET /operations/{id} și adoptăm starea core-ului. Nicio retrimitere
     * automată: 404 = decizia lui Lord („Trimite din nou", același ID).
     */
    private void reconcileOperations() {
        if (!Status.paired(this)) return;
        if (!operationsReconciling.compareAndSet(false, true)) return;
        new Thread(() -> {
            try {
                java.util.List<OperationRecovery.Record> snapshot;
                synchronized (operationsLock) {
                    snapshot = loadOperations();
                }
                boolean any = false;
                for (OperationRecovery.Record r : snapshot) {
                    if (!OperationRecovery.needsStatusCheck(r)) continue;
                    any = true;
                    String result = Status.get(this,
                            "/operations/" + r.operationId);
                    int code = httpCodeOf(result);
                    JSONObject body = Status.bodyOf(result);
                    JSONObject op = body == null ? null
                            : body.optJSONObject("operation");
                    String coreState = op == null ? null
                            : op.optString("state", null);
                    synchronized (operationsLock) {
                        java.util.List<OperationRecovery.Record> records =
                                loadOperations();
                        for (OperationRecovery.Record cur : records) {
                            if (cur.operationId.equals(r.operationId)) {
                                OperationRecovery.applyStatusResult(
                                        cur, code, coreState,
                                        System.currentTimeMillis());
                            }
                        }
                        saveOperations(records);
                    }
                }
                if (any) runOnUiThread(this::renderOperations);
            } finally {
                operationsReconciling.set(false);
            }
        }).start();
    }

    /** Anulare pe ID din UI; 409 = recitim starea, nu pretindem anulat. */
    private void cancelOperation(OperationRecovery.Record rec) {
        toast("Anulez…");
        new Thread(() -> {
            String result = Status.post(this,
                    "/operations/" + rec.operationId + "/cancel",
                    new JSONObject());
            int code = httpCodeOf(result);
            boolean recheck;
            synchronized (operationsLock) {
                java.util.List<OperationRecovery.Record> records = loadOperations();
                boolean rc = false;
                for (OperationRecovery.Record cur : records) {
                    if (cur.operationId.equals(rec.operationId)) {
                        rc = OperationRecovery.applyCancelResult(
                                cur, code, System.currentTimeMillis());
                    }
                }
                saveOperations(records);
                recheck = rc;
            }
            runOnUiThread(() -> {
                if (code == 200) toast("Anulat");
                else if (code == 404) toast("Nu a ajuns la Hades — nimic de anulat");
                else if (code == 409) toast("Nu mai poate fi anulat — verific starea");
                else toast("Nu știu dacă anularea a ajuns — verific starea");
                renderOperations();
                if (recheck || code == 0) reconcileOperations();
                refreshSoon();
            });
        }).start();
    }

    /** Retrimitere explicită (doar după 404): același ID, același text. */
    private void resendOperation(OperationRecovery.Record rec) {
        if (!missionSending.compareAndSet(false, true)) {
            toast("Se trimite deja…");
            return;
        }
        synchronized (operationsLock) {
            java.util.List<OperationRecovery.Record> records = loadOperations();
            for (OperationRecovery.Record cur : records) {
                if (cur.operationId.equals(rec.operationId)) {
                    cur.state = OperationRecovery.SENDING;
                }
            }
            saveOperations(records);
        }
        renderOperations();
        toast("Trimit din nou…");
        postMission(rec, false);
    }

    private void dismissOperation(OperationRecovery.Record rec) {
        synchronized (operationsLock) {
            java.util.List<OperationRecovery.Record> records = loadOperations();
            records.removeIf(r -> r.operationId.equals(rec.operationId));
            saveOperations(records);
        }
        renderOperations();
    }

    /**
     * Carduri scurte, umane, RO: misiunea + starea în cuvinte simple și
     * acțiunea posibilă (Anulează / Verifică acum / Trimite din nou).
     * ID-ul brut nu apare în suprafața principală.
     */
    private void renderOperations() {
        if (operationsBox == null) return;
        operationsBox.removeAllViews();
        java.util.List<OperationRecovery.Record> records;
        synchronized (operationsLock) {
            records = loadOperations();
        }
        long now = System.currentTimeMillis();
        for (OperationRecovery.Record r : records) {
            boolean recentTerminal = OperationRecovery.isTerminal(r.state)
                    && now - r.updatedAtMs < 15L * 60L * 1000L;
            if (OperationRecovery.isTerminal(r.state) && !recentTerminal) {
                continue;
            }
            LinearLayout card = itemCard();
            card.addView(eyebrow("MISIUNE TRIMISĂ DE TINE", MUTED));
            card.addView(text(truncate(r.text, 90), 16, TEXT, false));
            card.addView(text(OperationRecovery.humanState(r.state),
                    15, GOLD_LIGHT, false));
            final OperationRecovery.Record rec = r;
            if (OperationRecovery.cancellable(r)) {
                Button cancel = bigButton("Anulează misiunea", false);
                cancel.setOnClickListener(v -> cancelOperation(rec));
                card.addView(cancel);
            }
            if (OperationRecovery.UNKNOWN.equals(r.state)) {
                Button check = bigButton("Verifică acum", false);
                check.setOnClickListener(v -> reconcileOperations());
                card.addView(check);
            }
            if (OperationRecovery.NOT_FOUND.equals(r.state)) {
                Button resend = bigButton("Trimite din nou", true);
                resend.setOnClickListener(v -> resendOperation(rec));
                card.addView(resend);
                Button dismiss = bigButton("Renunță", false);
                dismiss.setOnClickListener(v -> dismissOperation(rec));
                card.addView(dismiss);
            }
            if (recentTerminal) {
                Button dismiss = bigButton("Închide", false);
                dismiss.setOnClickListener(v -> dismissOperation(rec));
                card.addView(dismiss);
            }
            operationsBox.addView(card);
        }
    }

    private void decide(String id, String digest, String decision) {
        toast("approve".equals(decision) ? "Aprob…" : "Refuz…");
        new Thread(() -> {
            String result;
            try {
                JSONObject body = new JSONObject();
                body.put("digest", digest);
                body.put("decision", decision);
                result = Status.post(this, "/approvals/" + id, body);
            } catch (Exception e) {
                result = "eroare: " + e.getMessage();
            }
            final String r = result;
            runOnUiThread(() -> {
                if (r.startsWith("200")) {
                    toast("approve".equals(decision) ? "Aprobat" : "Refuzat");
                } else if (r.startsWith("eroare:")) {
                    // Decizia poate să fi ajuns: aceeași apăsare din nou e
                    // sigură (core-ul recunoaște replay-ul), nu se dublează.
                    toast("Nu știu dacă decizia a ajuns — apasă din nou la fel, nu se dublează");
                } else {
                    toast(coreError(r));
                }
                refreshSoon();
            });
        }).start();
    }

    /**
     * Detaliul autentificat al unei aprobări: abia aici apar textul exact,
     * digestul și butoanele Aprob/Refuz. Folosit și pentru aprobările din
     * status, și pentru propunerile de memorie (prin approval_id).
     */
    private void loadApprovalDetail(LinearLayout box, String approvalId) {
        box.removeAllViews();
        if (approvalId == null || approvalId.isEmpty()) {
            box.addView(text("Fără id de aprobare — nu pot cere detaliul.", 15, MUTED, false));
            return;
        }
        if (!Status.paired(this)) {
            box.addView(pairingNeeded("fără conectare nu pot arăta textul exact și nu poți aproba"));
            return;
        }
        box.addView(text("Se încarcă textul exact…", 15, MUTED, false));
        new Thread(() -> {
            String result = Status.get(this, "/approvals/" + approvalId);
            runOnUiThread(() -> {
                box.removeAllViews();
                JSONObject detail = Status.bodyOf(result);
                if (detail != null && detail.optJSONObject("approval") != null) {
                    detail = detail.optJSONObject("approval");
                }
                if (!result.startsWith("200") || detail == null) {
                    box.addView(text(coreError(result), 15, RED, false));
                    return;
                }
                String exactText = detail.optString("text", "");
                String digest = detail.optString("digest", "");
                if (!exactText.isEmpty()) {
                    Button detailToggle = bigButton("Detalii tehnice", false);
                    box.addView(detailToggle);
                    TextView exact = text(exactText, 15, TEXT, false);
                    exact.setVisibility(View.GONE);
                    detailToggle.setOnClickListener(v -> {
                        boolean open = exact.getVisibility() != View.VISIBLE;
                        exact.setVisibility(open ? View.VISIBLE : View.GONE);
                        detailToggle.setText(open ? "Ascunde detaliile" : "Detalii tehnice");
                    });
                    exact.setTypeface(Typeface.MONOSPACE);
                    exact.setBackground(glassBg(12, Color.argb(255, 13, 13, 13),
                            Color.parseColor("#2F2F2F")));
                    exact.setPadding(dp(14), dp(12), dp(14), dp(12));
                    LinearLayout.LayoutParams exactLp = new LinearLayout.LayoutParams(
                            ViewGroup.LayoutParams.MATCH_PARENT,
                            ViewGroup.LayoutParams.WRAP_CONTENT);
                    exactLp.setMargins(0, dp(8), 0, dp(4));
                    exact.setLayoutParams(exactLp);
                    box.addView(exact);
                }
                if (!digest.isEmpty()) {
                    box.addView(text("digest " + digest.substring(0, Math.min(16, digest.length())) + "…",
                            14, MUTED, false));
                }
                // Revizorul orb: verdict consultativ față în față cu
                // propunerea; OBJECTION cere confirmare separată (al
                // doilea tap), nu e veto — gate-ul decide ca înainte.
                BlindReviewCard.View blindView = blindReviewView(detail);
                if (!blindView.chip.isEmpty()) {
                    int blindColor = "OBIECȚIE".equals(blindView.chip) ? RED
                            : "DE ACORD".equals(blindView.chip) ? TEXT : MUTED;
                    box.addView(text(blindView.chip + " · " + blindView.line,
                            15, blindColor, false));
                    for (String detailLine : blindView.detailLines) {
                        box.addView(text(detailLine, 14, MUTED, false));
                    }
                }
                // Gate de licență: verdictul pe sursa harvestuită,
                // față în față cu propunerea; ROȘU cere confirmare
                // separată (al doilea tap), nu e veto tehnic.
                LicenseVerdictCard.View licenseView = licenseVerdictView(detail);
                if (!licenseView.chip.isEmpty()) {
                    int licenseColor = "ROȘU".equals(licenseView.chip) ? RED
                            : "GALBEN".equals(licenseView.chip) ? MUTED : TEXT;
                    box.addView(text(licenseView.chip + " · " + licenseView.line,
                            15, licenseColor, false));
                    for (String detailLine : licenseView.detailLines) {
                        box.addView(text(detailLine, 14, MUTED, false));
                    }
                }
                LinearLayout row = new LinearLayout(this);
                row.setOrientation(LinearLayout.HORIZONTAL);
                Button ok = bigButton("Aprob", true);
                Button no = bigButton("Refuz", false);
                boolean actionable = !digest.isEmpty();
                ok.setEnabled(actionable);
                no.setEnabled(actionable);
                if (!actionable) { ok.setAlpha(0.45f); no.setAlpha(0.45f); }
                final boolean[] extraArmed = {false};
                ok.setOnClickListener(v -> {
                    if ((blindView.requiresExtraConfirm
                            || licenseView.requiresExtraConfirm) && !extraArmed[0]) {
                        extraArmed[0] = true;
                        ok.setText(licenseView.requiresExtraConfirm
                                ? LicenseVerdictCard.approveLabel(licenseView, true)
                                : BlindReviewCard.approveLabel(blindView, true));
                        return;
                    }
                    decide(approvalId, digest, "approve");
                });
                no.setOnClickListener(v -> decide(approvalId, digest, "reject"));
                LinearLayout.LayoutParams half = new LinearLayout.LayoutParams(
                        0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f);
                half.setMargins(dp(4), dp(6), dp(4), dp(6));
                ok.setLayoutParams(half);
                no.setLayoutParams(half);
                row.addView(ok);
                row.addView(no);
                box.addView(row);
            });
        }).start();
    }


    /** Extrage verdictul revizorului orb din detaliul aprobării. */
    private BlindReviewCard.View blindReviewView(JSONObject detail) {
        JSONObject br = detail == null ? null : detail.optJSONObject("blind_review");
        if (br == null) return BlindReviewCard.from(null, null, null);
        java.util.List<BlindReviewCard.Reason> reasons = new java.util.ArrayList<>();
        JSONArray arr = br.optJSONArray("reasons");
        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) {
                JSONObject r = arr.optJSONObject(i);
                if (r == null) continue;
                reasons.add(new BlindReviewCard.Reason(
                        r.optString("severity", ""), r.optString("file", ""),
                        r.optInt("line", 0), r.optString("message", "")));
            }
        }
        return BlindReviewCard.from(br.optString("state", ""), reasons,
                br.optString("unavailable_cause", ""));
    }

    /** Extrage verdictul gate-ului de licență din detaliul aprobării. */
    private LicenseVerdictCard.View licenseVerdictView(JSONObject detail) {
        JSONObject lg = detail == null ? null : detail.optJSONObject("license_gate");
        if (lg == null) return LicenseVerdictCard.from(null, null, null, null);
        java.util.List<String> reasons = new java.util.ArrayList<>();
        JSONArray arr = lg.optJSONArray("reasons");
        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) {
                String r = arr.optString(i, "");
                if (!r.isEmpty()) reasons.add(r);
            }
        }
        return LicenseVerdictCard.from(lg.optString("verdict", ""),
                lg.optString("source", ""), lg.optString("spdx", ""), reasons);
    }

    // ---------- v0.6: conversații / obiective / joburi / feed (core v0.7) ----------

    /** Șir sigur dintr-un obiect JSON (null JSON → ""). */
    private String str(JSONObject o, String key) {
        return (o == null || o.isNull(key)) ? "" : o.optString(key, "");
    }

    /** ts poate fi ISO sau epoch (secunde/milisecunde) — formatăm ce primim. */
    private String fmtTs(Object v) {
        if (v == null || JSONObject.NULL.equals(v)) return "";
        if (v instanceof Number) {
            long n = ((Number) v).longValue();
            if (n <= 0) return "";
            if (n < 100000000000L) n *= 1000L;
            return new SimpleDateFormat("dd MMM HH:mm", Locale.forLanguageTag("ro-RO"))
                    .format(new Date(n));
        }
        return shortTime(String.valueOf(v));
    }

    /** POST autentificat + toast + refresh; onOk (opțional) rulează pe UI la 2xx. */
    private void postAndRefresh(String path, JSONObject body, String okMsg, Runnable onOk) {
        if (!Status.paired(this)) {
            needPairing("această acțiune cere token");
            return;
        }
        new Thread(() -> {
            String result = Status.post(this, path, body);
            runOnUiThread(() -> {
                if (result.startsWith("200") || result.startsWith("201")
                        || result.startsWith("202")) {
                    toast(okMsg);
                    if (onOk != null) onOk.run();
                } else {
                    toast(coreError(result));
                }
                refreshSoon();
            });
        }).start();
    }

    private void renderConversations(String result) {
        if (conversationsBox == null) return;
        conversationsBox.removeAllViews();
        conversationHistoryBox.removeAllViews();
        if (result == null) {
            conversationsBox.addView(pairingNeeded("conversațiile cer token"));
            return;
        }
        JSONObject body = Status.bodyOf(result);
        if (!result.startsWith("200") || body == null) {
            conversationsBox.addView(text(coreError(result), 15, RED, false));
            return;
        }
        activeConversationId = str(body, "active_id");
        JSONArray conversations = body.optJSONArray("conversations");
        if (conversations == null || conversations.length() == 0) {
            conversationsBox.addView(emptyState(
                    "Nicio conversație încă — creează una mai jos."));
            if (missionConvView != null) missionConvView.setText("Conversație activă: —");
            return;
        }
        JSONObject active = null;
        for (int i = 0; i < conversations.length(); i++) {
            JSONObject conv = conversations.optJSONObject(i);
            if (conv == null) continue;
            String id = str(conv, "id");
            boolean isActive = !id.isEmpty() && id.equals(activeConversationId);
            if (isActive) active = conv;
            String title = firstNonEmpty(str(conv, "title"), "(fără titlu)");
            JSONArray messages = conv.optJSONArray("messages");
            int count = messages == null ? 0 : messages.length();
            LinearLayout row = itemCard();
            row.addView(text((isActive ? "● " : "") + title, 18,
                    isActive ? GOLD_LIGHT : TEXT, true));
            String updated = shortTime(str(conv, "updated_at"));
            row.addView(text((isActive ? "activă · " : "") + count
                    + (count == 1 ? " mesaj" : " mesaje")
                    + (updated.isEmpty() ? "" : " · " + updated), 14, MUTED, false));
            if (!isActive && !id.isEmpty()) {
                final String convId = id;
                Button open = bigButton("Deschide conversația", false);
                open.setOnClickListener(v -> switchConversation(convId));
                row.addView(open);
            }
            conversationsBox.addView(row);
        }
        if (missionConvView != null) {
            missionConvView.setText(active == null
                    ? "Conversație activă: — (misiunea pleacă fără conversație)"
                    : "Conversație activă: " + firstNonEmpty(str(active, "title"), "(fără titlu)"));
        }
        // Istoricul conversației active, ultimele 50 de mesaje
        if (active == null) {
            conversationHistoryBox.addView(emptyState("Nicio conversație activă."));
            return;
        }
        JSONArray messages = active.optJSONArray("messages");
        if (messages == null || messages.length() == 0) {
            conversationHistoryBox.addView(emptyState(
                    "Conversația activă e goală încă — scrie o misiune jos."));
            return;
        }
        int from = Math.max(0, messages.length() - 50);
        lastHistoryAssistantText = "";
        for (int i = from; i < messages.length(); i++) {
            JSONObject m = messages.optJSONObject(i);
            if (m == null) continue;
            if (!"user".equals(str(m, "role"))) {
                lastHistoryAssistantText = str(m, "text");
            }
            conversationHistoryBox.addView(
                    bubble(str(m, "role"), str(m, "text"), fmtTs(m.opt("ts"))));
        }
        reconcileStreamCard();
        // Fără scroll automat: la deschidere se vede ecranul principal Poki,
        // istoricul e dedesubt. La stream/misiune scroll-ul rămâne activ.
    }

    private void switchConversation(String id) {
        try {
            JSONObject body = new JSONObject();
            body.put("id", id);
            postAndRefresh("/conversations/active", body, "Conversație activă schimbată", null);
        } catch (Exception e) {
            toast("Eroare: " + e.getMessage());
        }
    }

    private void createConversation() {
        if (!Status.paired(this)) {
            needPairing("conversațiile cer token");
            return;
        }
        String title = newConversationField.getText().toString().trim();
        if (title.isEmpty()) title = "Conversație nouă";
        final String t = title;
        toast("Creez conversația…");
        new Thread(() -> {
            String result;
            try {
                JSONObject body = new JSONObject();
                body.put("title", t);
                result = Status.post(this, "/conversations", body);
            } catch (Exception e) {
                result = "eroare: " + e.getMessage();
            }
            // O facem activă imediat, ca misiunea următoare să intre în ea.
            JSONObject resp = Status.bodyOf(result);
            JSONObject conv = resp == null ? null : resp.optJSONObject("conversation");
            String newId = str(conv, "id");
            if ((result.startsWith("200") || result.startsWith("201")) && !newId.isEmpty()) {
                try {
                    JSONObject body = new JSONObject();
                    body.put("id", newId);
                    Status.post(this, "/conversations/active", body);
                } catch (Exception ignored) {
                }
            }
            final String r = result;
            runOnUiThread(() -> {
                if (r.startsWith("200") || r.startsWith("201")) {
                    newConversationField.setText("");
                    toast("Conversație creată și activă");
                } else {
                    toast(coreError(r));
                }
                refreshSoon();
            });
        }).start();
    }

    private void renderGoals(String result) {
        if (goalsBox == null) return;
        goalsBox.removeAllViews();
        if (result == null) {
            goalsBox.addView(pairingNeeded("obiectivele cer token"));
            return;
        }
        JSONObject body = Status.bodyOf(result);
        if (!result.startsWith("200") || body == null) {
            goalsBox.addView(text(coreError(result), 15, RED, false));
            return;
        }
        JSONArray goals = body.optJSONArray("goals");
        if (goals == null || goals.length() == 0) {
            goalsBox.addView(emptyState("Niciun obiectiv încă — adaugă primul mai jos."));
            return;
        }
        for (int i = 0; i < goals.length(); i++) {
            JSONObject goal = goals.optJSONObject(i);
            if (goal == null) continue;
            String id = str(goal, "id");
            String state = str(goal, "state");
            boolean closed = "closed".equals(state) || "done".equals(state)
                    || !str(goal, "closed_at").isEmpty();
            LinearLayout row = itemCard();
            row.addView(eyebrow(closed ? "OBIECTIV ÎNCHIS" : "OBIECTIV ACTIV",
                    closed ? MUTED : GREEN));
            row.addView(text(firstNonEmpty(str(goal, "title"), "(fără titlu)"), 18, TEXT, true));
            String created = shortTime(str(goal, "created_at"));
            row.addView(text((closed ? "✓ închis" : "● activ")
                    + (state.isEmpty() || closed ? "" : " (" + state + ")")
                    + (created.isEmpty() ? "" : " · din " + created), 14,
                    closed ? MUTED : GREEN, false));
            if (!closed && !id.isEmpty()) {
                final String goalId = id;
                Button close = bigButton("Închide obiectivul", false);
                close.setOnClickListener(v -> {
                    try {
                        JSONObject b = new JSONObject();
                        b.put("id", goalId);
                        postAndRefresh("/goals/close", b, "Obiectiv închis", null);
                    } catch (Exception e) {
                        toast("Eroare: " + e.getMessage());
                    }
                });
                row.addView(close);
            }
            goalsBox.addView(row);
        }
    }

    private void addGoal() {
        String title = goalField.getText().toString().trim();
        if (title.isEmpty()) {
            toast("Scrie obiectivul întâi");
            return;
        }
        try {
            JSONObject body = new JSONObject();
            body.put("title", title);
            postAndRefresh("/goals", body, "Obiectiv adăugat",
                    () -> goalField.setText(""));
        } catch (Exception e) {
            toast("Eroare: " + e.getMessage());
        }
    }

    private void renderJobs(String result) {
        if (jobsBox == null) return;
        jobsBox.removeAllViews();
        if (result == null) {
            jobsBox.addView(pairingNeeded("joburile cer token"));
            return;
        }
        JSONObject body = Status.bodyOf(result);
        if (!result.startsWith("200") || body == null) {
            jobsBox.addView(text(coreError(result), 15, RED, false));
            return;
        }
        JSONArray jobs = body.optJSONArray("jobs");
        if (jobs == null || jobs.length() == 0) {
            jobsBox.addView(emptyState("Niciun job recurent încă — propune unul mai jos."));
            return;
        }
        for (int i = 0; i < jobs.length(); i++) {
            JSONObject job = jobs.optJSONObject(i);
            if (job == null) continue;
            String id = str(job, "id");
            boolean enabled = job.optBoolean("enabled", false);
            LinearLayout row = itemCard();
            row.addView(eyebrow(enabled ? "JOB ACTIV" : "JOB DEZACTIVAT",
                    enabled ? GREEN : MUTED));
            row.addView(text(firstNonEmpty(str(job, "title"), "(fără titlu)"), 18, TEXT, true));
            String missionText = str(job, "mission_text");
            if (!missionText.isEmpty()) row.addView(text(missionText, 16, TEXT, false));
            StringBuilder meta = new StringBuilder();
            meta.append(enabled ? "● activ" : "○ dezactivat");
            long interval = job.optLong("interval_minutes", 0);
            if (interval > 0) meta.append(" · la ").append(interval).append(" min");
            String last = shortTime(str(job, "last_run_at"));
            if (!last.isEmpty()) meta.append(" · ultima rulare ").append(last);
            String next = shortTime(str(job, "next_run_at"));
            if (enabled && !next.isEmpty()) meta.append(" · următoarea ").append(next);
            row.addView(text(meta.toString(), 14, enabled ? GREEN : MUTED, false));
            if (!id.isEmpty()) {
                final String jobId = id;
                final boolean target = !enabled;
                Button toggle = bigButton(enabled ? "Dezactivează jobul" : "Activează jobul",
                        false);
                toggle.setOnClickListener(v -> {
                    try {
                        JSONObject b = new JSONObject();
                        b.put("id", jobId);
                        b.put("enabled", target);
                        postAndRefresh("/jobs/toggle", b,
                                target ? "Job activat" : "Job dezactivat", null);
                    } catch (Exception e) {
                        toast("Eroare: " + e.getMessage());
                    }
                });
                row.addView(toggle);
            }
            jobsBox.addView(row);
        }
    }

    private void createJob() {
        String title = jobTitleField.getText().toString().trim();
        String missionText = jobMissionField.getText().toString().trim();
        String intervalText = jobIntervalField.getText().toString().trim();
        if (title.isEmpty() || missionText.isEmpty()) {
            toast("Scrie titlul și misiunea jobului");
            return;
        }
        int interval;
        try {
            interval = Integer.parseInt(intervalText);
        } catch (Exception e) {
            toast("Intervalul trebuie să fie un număr de minute");
            return;
        }
        if (interval <= 0) {
            toast("Intervalul trebuie să fie peste 0 minute");
            return;
        }
        try {
            JSONObject body = new JSONObject();
            body.put("title", title);
            body.put("mission_text", missionText);
            body.put("interval_minutes", interval);
            postAndRefresh("/jobs", body,
                    "Job propus — aprobă-l în Chat, prin poartă", () -> {
                        jobTitleField.setText("");
                        jobMissionField.setText("");
                    });
        } catch (Exception e) {
            toast("Eroare: " + e.getMessage());
        }
    }

    private void renderFeed(String result) {
        if (feedBox == null) return;
        feedBox.removeAllViews();
        if (result == null) {
            feedBox.addView(pairingNeeded("feed-ul cere token"));
            return;
        }
        JSONObject body = Status.bodyOf(result);
        if (!result.startsWith("200") || body == null) {
            feedBox.addView(text(coreError(result), 15, RED, false));
            return;
        }
        JSONArray cards = body.optJSONArray("cards");
        if (cards == null || cards.length() == 0) {
            feedBox.addView(emptyState("Feed gol încă — nimic pregătit de Hades."));
            return;
        }
        for (int i = 0; i < cards.length(); i++) {
            JSONObject feedCard = cards.optJSONObject(i);
            if (feedCard == null) continue;
            LinearLayout row = itemCard();
            StringBuilder meta = new StringBuilder();
            String source = str(feedCard, "source");
            if (!source.isEmpty()) meta.append(source);
            String created = shortTime(str(feedCard, "created_at"));
            if (!created.isEmpty()) {
                if (meta.length() > 0) meta.append(" · ");
                meta.append(created);
            }
            if (meta.length() > 0) row.addView(eyebrow(meta.toString(), MUTED));
            String title = str(feedCard, "title");
            if (!title.isEmpty()) row.addView(text(title, 18, TEXT, true));
            String cardBody = str(feedCard, "body");
            if (!cardBody.isEmpty()) row.addView(text(cardBody, 17, TEXT, false));
            feedBox.addView(row);
        }
    }

    // ---------- istoric (/events) + propuneri memorie (/memory), autentificat ----------

    private boolean historyDiagnostic = false;

    private void renderHistory(String result) {
        if (historyBox == null) return;
        historyBox.removeAllViews();
        if (result == null) {
            historyBox.addView(pairingNeeded("istoricul cere token"));
            return;
        }
        JSONObject body = Status.bodyOf(result);
        if (!result.startsWith("200") || body == null) {
            historyBox.addView(text(coreError(result), 15, RED, false));
            return;
        }
        JSONObject verify = body.optJSONObject("verify");
        if (verify != null) {
            historyBox.addView(text("lanț verificat: "
                    + (verify.optBoolean("ok", false) ? "OK" : "RUPT")
                    + " · " + verify.optLong("count", 0) + " evenimente", 14, MUTED, false));
        }
        JSONArray events = body.optJSONArray("events");
        if (events == null || events.length() == 0) {
            historyBox.addView(emptyState("Niciun eveniment încă."));
            return;
        }
        // Stare umană: loop:* nu se arată brut, stream-urile se colapsează
        // într-un singur rând (EventHumanizer, testat determinist).
        java.util.List<String> types = new ArrayList<>();
        java.util.List<String> times = new ArrayList<>();
        java.util.List<String> details = new ArrayList<>();
        for (int i = events.length() - 1; i >= 0; i--) {
            JSONObject e = events.optJSONObject(i);
            if (e == null) continue;
            types.add(e.optString("type", ""));
            times.add(shortTime(e.optString("ts", "")));
            JSONObject payload = e.optJSONObject("payload");
            details.add(payload == null ? "" : firstNonEmpty(
                    payload.optString("decision"), payload.optString("kind")));
        }
        for (EventHumanizer.Row row : EventHumanizer.humanize(types, times, details, 30)) {
            LinearLayout line = new LinearLayout(this);
            line.setOrientation(LinearLayout.VERTICAL);
            line.setPadding(0, dp(8), 0, dp(8));
            line.addView(text(row.label, 16, row.error ? RED : TEXT, false));
            if (!row.meta.isEmpty()) {
                line.addView(text(row.meta, 14, MUTED, false));
            }
            historyBox.addView(line);
            historyBox.addView(divider());
        }
        // Detaliul tehnic brut: doar la cerere explicită, în diagnostic.
        LinearLayout rawBox = new LinearLayout(this);
        rawBox.setOrientation(LinearLayout.VERTICAL);
        rawBox.setVisibility(historyDiagnostic ? View.VISIBLE : View.GONE);
        int shown = 0;
        for (int i = events.length() - 1; i >= 0 && shown < 50; i--, shown++) {
            JSONObject e = events.optJSONObject(i);
            if (e == null) continue;
            StringBuilder raw = new StringBuilder();
            raw.append(shortTime(e.optString("ts", ""))).append("  ")
                    .append(e.optString("type", "?"));
            JSONObject payload = e.optJSONObject("payload");
            if (payload != null) {
                String detail = firstNonEmpty(payload.optString("text"),
                        payload.optString("stopReason"), payload.optString("decision"),
                        payload.optString("tool"), payload.optString("kind"),
                        payload.optString("error"));
                if (!detail.isEmpty()) {
                    if (detail.length() > 200) detail = detail.substring(0, 200) + "…";
                    raw.append(" — ").append(detail);
                }
            }
            TextView rawRow = text(raw.toString(), 14, MUTED, false);
            rawRow.setPadding(0, dp(4), 0, dp(4));
            rawBox.addView(rawRow);
        }
        Button diagnostic = bigButton(historyDiagnostic
                ? "Ascunde diagnosticul tehnic" : "Diagnostic tehnic (evenimente brute)", false);
        diagnostic.setOnClickListener(v -> {
            historyDiagnostic = !historyDiagnostic;
            rawBox.setVisibility(historyDiagnostic ? View.VISIBLE : View.GONE);
            diagnostic.setText(historyDiagnostic
                    ? "Ascunde diagnosticul tehnic" : "Diagnostic tehnic (evenimente brute)");
        });
        historyBox.addView(diagnostic);
        historyBox.addView(rawBox);
    }

    private void renderMemoryProposals(String result) {
        if (memoryBox == null) return;
        memoryBox.removeAllViews();
        if (result == null) {
            memoryBox.addView(pairingNeeded("propunerile cer token"));
            return;
        }
        JSONObject body = Status.bodyOf(result);
        if (!result.startsWith("200") || body == null) {
            memoryBox.addView(text(coreError(result), 15, RED, false));
            return;
        }
        JSONArray proposals = body.optJSONArray("proposals");
        if (proposals == null || proposals.length() == 0) {
            memoryBox.addView(emptyState("Nicio propunere în așteptare."));
            return;
        }
        for (int i = 0; i < proposals.length(); i++) {
            JSONObject p = proposals.optJSONObject(i);
            if (p == null) continue;
            LinearLayout a = itemCard();
            a.addView(eyebrow("PROPUNERE · " + p.optString("kind", "?"), MUTED));
            a.addView(text(p.optString("text", ""), 17, TEXT, false));
            String reason = p.optString("reason", "");
            if (!reason.isEmpty()) a.addView(text("motiv: " + reason, 15, MUTED, false));
            StringBuilder metaLine = new StringBuilder();
            if (!p.optString("type", "").isEmpty()) metaLine.append(p.optString("type", ""));
            if (!p.optString("tier", "").isEmpty()) {
                if (metaLine.length() > 0) metaLine.append(" · ");
                metaLine.append(p.optString("tier", ""));
            }
            if (metaLine.length() > 0) a.addView(text(metaLine.toString(), 14, MUTED, false));
            String approvalId = p.isNull("approval_id") ? "" : p.optString("approval_id", "");
            LinearLayout detailBox = new LinearLayout(this);
            detailBox.setOrientation(LinearLayout.VERTICAL);
            a.addView(detailBox);
            if (approvalId.isEmpty()) {
                detailBox.addView(text("Fără aprobare activă (posibil expirată) — decizia nu se poate da de aici.",
                        14, MUTED, false));
            } else {
                loadApprovalDetail(detailBox, approvalId);
            }
            memoryBox.addView(a);
        }
    }

    /** ISO 8601 → "dd MMM HH:mm" local; dacă nu se parsează, întoarce șirul brut scurtat. */
    private String shortTime(String iso) {
        if (iso == null || iso.isEmpty()) return "";
        long ms = Status.updatedAtMs(wrapTs(iso));
        if (ms <= 0) return iso.length() > 16 ? iso.substring(0, 16) : iso;
        return new SimpleDateFormat("dd MMM HH:mm", Locale.forLanguageTag("ro-RO"))
                .format(new Date(ms));
    }

    private JSONObject wrapTs(String iso) {
        try {
            JSONObject o = new JSONObject();
            o.put("updated_at", iso);
            return o;
        } catch (Exception e) {
            return new JSONObject();
        }
    }

    // ---------- pairing ----------

    private void updatePairUi() {
        if (pairStatusView == null) return;
        if (Status.paired(this)) {
            String id = Status.deviceId(this);
            pairStatusView.setText("conectat ca " + (id.isEmpty() ? "(device necunoscut)" : id));
            disconnectBtn.setVisibility(View.VISIBLE);
        } else {
            pairStatusView.setText("neconectat — misiunile și aprobările cer pairing");
            disconnectBtn.setVisibility(View.GONE);
        }
        refreshMoreHub();
    }

    private void pair() {
        String code = pairCodeField.getText().toString().trim();
        if (code.isEmpty()) {
            toast("Scrie codul de pairing de pe PC");
            return;
        }
        toast("Conectez…");
        new Thread(() -> {
            String result;
            try {
                JSONObject body = new JSONObject();
                body.put("code", code);
                body.put("name", "Hades Android (" + Build.MODEL + ")");
                result = Status.post(this, "/pair", body);
            } catch (Exception e) {
                result = "eroare: " + e.getMessage();
            }
            final String r = result;
            runOnUiThread(() -> {
                JSONObject body = Status.bodyOf(r);
                String token = body == null ? "" : body.optString("token", "");
                if ((r.startsWith("200") || r.startsWith("201")) && !token.isEmpty()) {
                    Status.savePairing(this, body.optString("device_id", ""), token);
                    pairCodeField.setText("");
                    updatePairUi();
                    toast("conectat ca " + Status.deviceId(this));
                    startWatcherIfPaired();
                    startStream();
                    refresh();
                    checkUpdate(false);
                } else if (r.startsWith("401") || r.startsWith("403")) {
                    toast("Cod greșit sau expirat — citește codul proaspăt de pe PC");
                } else {
                    toast(coreError(r));
                }
            });
        }).start();
    }

    /** Reîmprospătare după o acțiune, cu o mică așteptare ca bucla să avanseze. */
    private void refreshSoon() {
        new Thread(() -> {
            try { Thread.sleep(1200); } catch (InterruptedException ignored) {}
            runOnUiThread(this::refresh);
        }).start();
    }

    private View fsmStrip(String current) {
        HorizontalScrollView scroll = new HorizontalScrollView(this);
        scroll.setHorizontalScrollBarEnabled(false);
        LinearLayout row = new LinearLayout(this);
        row.setOrientation(LinearLayout.HORIZONTAL);
        row.setGravity(Gravity.CENTER_VERTICAL);
        row.setPadding(0, dp(8), 0, dp(8));
        for (int i = 0; i < FSM.length; i++) {
            if (i > 0) {
                TextView arrow = text(" → ", 14, GRAY, false);
                row.addView(arrow);
            }
            TextView chip = text(FSM[i], 14, MUTED, true);
            chip.setPadding(dp(12), dp(8), dp(12), dp(8));
            GradientDrawable g = new GradientDrawable();
            g.setCornerRadius(dp(20));
            if (FSM[i].equals(current)) {
                g.setColor(GOLD);
                chip.setTextColor(Color.BLACK);
            } else {
                g.setColor(Color.parseColor("#212121"));
                g.setStroke(dp(1), Color.parseColor("#2F2F2F"));
            }
            chip.setBackground(g);
            row.addView(chip);
        }
        scroll.addView(row);
        return scroll;
    }

    private String compact(Object v) {
        if (v == null) return "?";
        if (v instanceof JSONObject) {
            JSONObject o = (JSONObject) v;
            StringBuilder sb = new StringBuilder();
            Iterator<String> keys = o.keys();
            boolean first = true;
            while (keys.hasNext()) {
                String k = keys.next();
                if (!first) sb.append(" · ");
                first = false;
                sb.append(k).append('=').append(o.opt(k));
            }
            return sb.length() == 0 ? "{}" : sb.toString();
        }
        return String.valueOf(v);
    }

    private String firstNonEmpty(String... values) {
        for (String v : values) if (v != null && !v.isEmpty()) return v;
        return "";
    }

    // ---------- PC în WebView ----------

    private void openPc() {
        if (webRoot == null) {
            webRoot = new LinearLayout(this);
            webRoot.setOrientation(LinearLayout.VERTICAL);
            webRoot.setBackgroundColor(BG);
            Button back = backButton();
            back.setOnClickListener(v -> setContentView(mainRoot));
            webRoot.addView(back);
            webView = new WebView(this);
            WebSettings s = webView.getSettings();
            s.setJavaScriptEnabled(true);
            s.setDomStorageEnabled(true);
            s.setBuiltInZoomControls(true);
            s.setDisplayZoomControls(false);
            s.setLoadWithOverviewMode(true);
            s.setUseWideViewPort(true);
            webView.setWebViewClient(new WebViewClient());
            webRoot.addView(webView, new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        }
        webView.loadUrl(Status.pcUrl(this));
        setContentView(webRoot);
    }

    @Override
    public void onBackPressed() {
        if (webRoot != null && webRoot.getParent() != null) {
            if (webView != null && webView.canGoBack()) {
                webView.goBack();
            } else {
                setContentView(mainRoot);
            }
            return;
        }
        if (activeTab == 3 && activeMorePage != null) {
            showMorePage(null);
            return;
        }
        if (activeTab != 0) {
            showTab(0);
            return;
        }
        super.onBackPressed();
    }

    // ---------- captură + outbox ----------

    private void startVoice(int requestCode) {
        Intent i = new Intent(RecognizerIntent.ACTION_RECOGNIZE_SPEECH);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE_MODEL, RecognizerIntent.LANGUAGE_MODEL_FREE_FORM);
        i.putExtra(RecognizerIntent.EXTRA_LANGUAGE, "ro-RO");
        i.putExtra(RecognizerIntent.EXTRA_PROMPT, "Vorbește, Lord");
        try {
            startActivityForResult(i, requestCode);
        } catch (Exception e) {
            toast("Recunoașterea vocală nu e disponibilă pe telefon");
        }
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if ((requestCode == REQ_VOICE || requestCode == REQ_VOICE_MISSION)
                && resultCode == RESULT_OK && data != null) {
            ArrayList<String> results = data.getStringArrayListExtra(RecognizerIntent.EXTRA_RESULTS);
            if (results != null && !results.isEmpty()) {
                // Dictarea intră în câmp, vizibilă; trimiterea rămâne apăsarea lui Lord.
                EditText target = requestCode == REQ_VOICE_MISSION ? missionField : captureField;
                String existing = target.getText().toString().trim();
                target.setText(existing.isEmpty() ? results.get(0) : existing + " " + results.get(0));
                target.setSelection(target.getText().length());
                if (requestCode == REQ_VOICE_MISSION) {
                    toast("Verifică textul, apoi apasă Trimite misiunea");
                }
            }
        }
    }

    private JSONArray outbox() {
        String s = Status.prefs(this).getString("outbox", "[]");
        try {
            return new JSONArray(s);
        } catch (Exception e) {
            return new JSONArray();
        }
    }

    private void saveOutbox(JSONArray arr) {
        Status.prefs(this).edit().putString("outbox", arr.toString()).apply();
    }

    private void saveCapture() {
        String t = captureField.getText().toString().trim();
        if (t.isEmpty()) {
            toast("Nimic de salvat");
            return;
        }
        try {
            synchronized (outboxLock) {
                JSONArray arr = outbox();
                JSONObject item = new JSONObject();
                item.put("id", UUID.randomUUID().toString());
                item.put("ts", System.currentTimeMillis());
                item.put("text", t);
                item.put("state", "pending");
                arr.put(item);
                saveOutbox(arr);
            }
            captureField.setText("");
            renderOutbox();
            toast("Salvat în outbox (pending)");
        } catch (Exception e) {
            toast("Eroare la salvare");
        }
    }

    private void renderOutbox() {
        outboxBox.removeAllViews();
        refreshMoreHub();
        JSONArray arr = outbox();
        if (arr.length() == 0) {
            outboxBox.addView(emptyState("Gol. Capturează ceva mai sus."));
            return;
        }
        SimpleDateFormat fmt = new SimpleDateFormat("dd MMM HH:mm", Locale.forLanguageTag("ro-RO"));
        for (int i = arr.length() - 1; i >= 0; i--) {
            JSONObject item = arr.optJSONObject(i);
            if (item == null) continue;
            final int index = i;
            final String body = item.optString("text", "");
            long ts = item.optLong("ts", 0);
            String state = entryState(item);
            String proposalId = item.optString("proposal_id", "");
            String lastError = item.optString("last_error", "");
            String stateLabel;
            int stateColor;
            if ("sent".equals(state)) {
                String shortId = proposalId.length() > 12
                        ? proposalId.substring(0, 12) + "…" : proposalId;
                stateLabel = "Trimis ca propunere"
                        + (shortId.isEmpty() ? "" : " · id " + shortId);
                stateColor = GREEN;
            } else if ("failed".equals(state)) {
                stateLabel = "Eșuat — se reîncearcă la sincronizare"
                        + (lastError.isEmpty() ? "" : " · " + lastError);
                stateColor = RED;
            } else {
                stateLabel = "În așteptare"
                        + (lastError.isEmpty() ? "" : " · ultima încercare: " + lastError);
                stateColor = GOLD_LIGHT;
            }
            LinearLayout row = new LinearLayout(this);
            row.setOrientation(LinearLayout.VERTICAL);
            row.addView(text(stateLabel, 14, stateColor, true));
            row.addView(text(fmt.format(new Date(ts)) + " — " + body, 16, TEXT, false));
            row.setPadding(dp(16), dp(12), dp(16), dp(12));
            row.setMinimumHeight(dp(48));
            GradientDrawable g = new GradientDrawable();
            g.setColor(Color.parseColor("#171717"));
            g.setCornerRadius(dp(16));
            g.setStroke(dp(1), Color.parseColor("#2F2F2F"));
            row.setBackground(g);
            LinearLayout.LayoutParams lp = new LinearLayout.LayoutParams(
                    ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT);
            lp.setMargins(0, dp(4), 0, dp(4));
            row.setLayoutParams(lp);
            row.setOnClickListener(v -> {
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null) {
                    cm.setPrimaryClip(ClipData.newPlainText("hades-capture", body));
                    toast("Copiat");
                }
            });
            row.setOnLongClickListener(v -> {
                synchronized (outboxLock) {
                    JSONArray fresh = outbox();
                    JSONArray kept = new JSONArray();
                    for (int j = 0; j < fresh.length(); j++) {
                        if (j != index) kept.put(fresh.opt(j));
                    }
                    saveOutbox(kept);
                }
                renderOutbox();
                toast("Șters din outbox");
                return true;
            });
            outboxBox.addView(row);
        }
    }


    // ---------- sincronizare outbox → propuneri de memorie (v0.5) ----------

    /** Rezultatul unei sincronizări; blocked: "" | "token" | "retea". */
    private static final class SyncResult {
        int sent = 0;
        int failed = 0;
        String blocked = "";
    }

    /** Starea unei intrări; intrările vechi fără stare sunt pending. */
    private String entryState(JSONObject item) {
        String s = item.optString("state", "pending");
        return ("sent".equals(s) || "failed".equals(s)) ? s : "pending";
    }

    private int syncableCount() {
        JSONArray arr = outbox();
        int n = 0;
        for (int i = 0; i < arr.length(); i++) {
            JSONObject item = arr.optJSONObject(i);
            if (item != null && !"sent".equals(entryState(item))) n++;
        }
        return n;
    }

    private String truncate(String s, int max) {
        if (s == null) return "";
        return s.length() > max ? s.substring(0, max) + "…" : s;
    }

    /** Marchează o intrare (după id) fără să reînvie una ștearsă între timp. */
    private void markOutboxEntry(String id, String state, String proposalId, String lastError) {
        synchronized (outboxLock) {
            JSONArray arr = outbox();
            for (int i = 0; i < arr.length(); i++) {
                JSONObject item = arr.optJSONObject(i);
                if (item == null || !id.equals(item.optString("id", ""))) continue;
                try {
                    item.put("state", state);
                    if (proposalId != null) item.put("proposal_id", proposalId);
                    if ("sent".equals(state)) item.put("sent_ts", System.currentTimeMillis());
                    if (lastError == null) item.remove("last_error");
                    else item.put("last_error", lastError);
                } catch (Exception ignored) {
                }
                saveOutbox(arr);
                return;
            }
        }
    }

    /**
     * Trimite fiecare intrare pending/failed ca propunere de memorie.
     * Blocant — doar de pe thread de fundal. Null dacă nu e pairing sau o
     * sincronizare rulează deja. La 202 → sent + proposal_id; la rețea/401
     * intrarea rămâne pending și sincronizarea se oprește (restul ar pica la
     * fel); la alt răspuns HTTP → failed, se reîncearcă la următoarea
     * sincronizare. Nicio intrare nu se pierde offline.
     */
    private SyncResult syncOutboxBlocking() {
        if (!Status.paired(this)) return null;
        if (!outboxSyncing.compareAndSet(false, true)) return null;
        try {
            // Candidații, cu id asigurat (intrările vechi primesc id acum,
            // ca marcarea să nu depindă de index dacă Lord șterge/adaugă).
            ArrayList<String[]> candidates = new ArrayList<>();
            synchronized (outboxLock) {
                JSONArray arr = outbox();
                boolean changed = false;
                for (int i = 0; i < arr.length(); i++) {
                    JSONObject item = arr.optJSONObject(i);
                    if (item == null || "sent".equals(entryState(item))) continue;
                    String id = item.optString("id", "");
                    if (id.isEmpty()) {
                        id = UUID.randomUUID().toString();
                        try {
                            item.put("id", id);
                            if (!item.has("state")) item.put("state", "pending");
                        } catch (Exception ignored) {
                        }
                        changed = true;
                    }
                    candidates.add(new String[]{id, item.optString("text", "")});
                }
                if (changed) saveOutbox(arr);
            }
            SyncResult result = new SyncResult();
            for (String[] cand : candidates) {
                String id = cand[0];
                String bodyText = cand[1].trim();
                if (bodyText.isEmpty()) {
                    markOutboxEntry(id, "failed", null, "text gol");
                    result.failed++;
                    continue;
                }
                String response;
                try {
                    JSONObject body = new JSONObject();
                    body.put("text", bodyText);
                    body.put("type", "fact");
                    body.put("tier", "internal");
                    body.put("source", "captură app Hades");
                    // Id-ul persistent al intrării e cheia de idempotență:
                    // un 202 pierdut + resincronizare nu dublează propunerea.
                    body.put("operation_id", id);
                    response = Status.post(this, "/memory/propose", body);
                } catch (Exception e) {
                    response = "eroare: " + e.getMessage();
                }
                if (response.startsWith("202")) {
                    JSONObject respBody = Status.bodyOf(response);
                    JSONObject proposal = respBody == null ? null : respBody.optJSONObject("proposal");
                    String proposalId = proposal == null ? "" : proposal.optString("id", "");
                    markOutboxEntry(id, "sent", proposalId, null);
                    result.sent++;
                } else if (response.startsWith("401") || response.startsWith("403")) {
                    markOutboxEntry(id, "pending", null,
                            "token invalid/revocat (" + response.substring(0, 3) + ")");
                    result.blocked = "token";
                    break;
                } else if (response.startsWith("eroare:")) {
                    markOutboxEntry(id, "pending", null,
                            "rețea: " + truncate(response.substring("eroare:".length()).trim(), 80));
                    result.blocked = "retea";
                    break;
                } else {
                    markOutboxEntry(id, "failed", null, "core: " + truncate(response, 80));
                    result.failed++;
                }
            }
            return result;
        } finally {
            outboxSyncing.set(false);
        }
    }

    private void syncOutboxManual() {
        if (!Status.paired(this)) {
            needPairing("sincronizarea cere token");
            return;
        }
        if (outboxSyncing.get()) {
            toast("Sincronizare deja în curs…");
            return;
        }
        if (syncableCount() == 0) {
            toast("Nimic de sincronizat — nicio intrare pending");
            return;
        }
        toast("Sincronizez outbox-ul…");
        new Thread(() -> {
            SyncResult r = syncOutboxBlocking();
            runOnUiThread(() -> {
                renderOutbox();
                if (r == null) {
                    toast("Sincronizare deja în curs…");
                    return;
                }
                if ("token".equals(r.blocked)) {
                    toast("Token invalid/revocat — refă pairing-ul. Intrările rămân pending.");
                } else if ("retea".equals(r.blocked)) {
                    toast("Core de neatins (rețea) — intrările rămân pending, fără pierdere.");
                } else if (r.sent == 0 && r.failed == 0) {
                    toast("Nimic de sincronizat");
                } else {
                    StringBuilder msg = new StringBuilder();
                    if (r.sent > 0) {
                        msg.append(r.sent == 1
                                ? "1 captură trimisă ca propunere"
                                : r.sent + " capturi trimise ca propuneri");
                    } else {
                        msg.append("Nicio captură trimisă");
                    }
                    if (r.failed > 0) {
                        msg.append(" · ").append(r.failed)
                                .append(" eșuate (se reîncearcă la sincronizare)");
                    }
                    toast(msg.toString());
                }
                if (r.sent > 0) refresh(false);
            });
        }).start();
    }

    // ---------- notificări de aprobare (watcher) ----------

    private void requestNotificationPermission() {
        if (Build.VERSION.SDK_INT >= 33
                && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
                        != PackageManager.PERMISSION_GRANTED) {
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 44);
        }
    }

    private void startWatcherIfPaired() {
        if (!Status.paired(this)) return;
        try {
            Intent i = new Intent(this, ApprovalWatcherService.class);
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(i);
            else startService(i);
        } catch (Exception ignored) {
            // Fără watcher, aprobările rămân vizibile în app la refresh.
        }
    }

    // ---------- chat cu streaming SSE ----------

    private void startStream() {
        if (!Status.paired(this) || streamRunning) {
            if (streamStateView != null && !Status.paired(this)) {
                streamStateView.setText("Telefon neconectat — atinge ca să-l conectezi");
                streamStateView.setOnClickListener(v -> openMore(MORE_CONNECT));
            }
            return;
        }
        streamRunning = true;
        new Thread(() -> {
            while (streamRunning && Status.paired(this)) {
                HttpURLConnection conn = null;
                try {
                    conn = (HttpURLConnection) new URL(Status.baseUrl(this) + "/stream")
                            .openConnection();
                    conn.setConnectTimeout(5000);
                    conn.setReadTimeout(0);
                    conn.setRequestProperty("Accept", "text/event-stream");
                    conn.setRequestProperty("X-Hades-Token", Status.token(this));
                    if (conn.getResponseCode() != 200) {
                        setStreamState("stream: core a refuzat (" + conn.getResponseCode() + ")");
                        Thread.sleep(5000);
                        continue;
                    }
                    setStreamState("stream: conectat, live");
                    BufferedReader r = new BufferedReader(new InputStreamReader(
                            conn.getInputStream(), StandardCharsets.UTF_8));
                    String line;
                    while ((line = r.readLine()) != null) {
                        if (line.startsWith("data: ")) {
                            handleStreamEvent(line.substring(6));
                        }
                    }
                } catch (Exception e) {
                    setStreamState("stream: deconectat, reîncerc…");
                } finally {
                    if (conn != null) conn.disconnect();
                }
                try { Thread.sleep(3000); } catch (InterruptedException ignored) {}
            }
            streamRunning = false;
        }).start();
    }

    private void setStreamState(String s) {
        runOnUiThread(() -> {
            if (streamStateView != null) streamStateView.setText(s);
            if (heroStateView != null
                    && (s.contains("deconectat") || s.contains("a refuzat"))) {
                heroStateView.setText("Conexiune pierdută, reîncerc…");
                heroStateView.setTextColor(MUTED);
            }
        });
    }

    /** Istoric vs live: același răspuns final o singură dată (bug S20 21:04). */
    private void reconcileStreamCard() {
        if (streamCard == null) return;
        String live = !streamFinalText.isEmpty() ? streamFinalText
                : (streamAnswerView == null ? "" : String.valueOf(streamAnswerView.getText()));
        boolean show = ChatDedup.shouldShowLive(live, lastHistoryAssistantText);
        streamCard.setVisibility(show ? View.VISIBLE : View.GONE);
    }

    private void handleStreamEvent(String json) {
        try {
            JSONObject e = new JSONObject(json);
            String type = e.optString("type", "");
            JSONObject d = e.optJSONObject("data");
            if (d == null) d = new JSONObject();
            final JSONObject data = d;
            runOnUiThread(() -> {
                switch (type) {
                    case "mission_start":
                        streamFinalText = "";
                        if (streamCard != null) streamCard.setVisibility(View.VISIBLE);
                        streamAnswer.setLength(0);
                        streamAnswerView.setText("Hades scrie…");
                        streamAnswerView.setTextColor(MUTED);
                        if (streamTitleView != null) streamTitleView.setText("HADES SCRIE…");
                        streamLogView.setText("misiune: " + data.optString("text", ""));
                        scrollChatToBottom();
                        break;
                    case "fsm":
                        streamStateView.setText("● Hades lucrează…");
                        if (heroStateView != null) {
                            // Text uman, fara enum brut si fara verde: culoarea
                            // de status vine doar din insigna LIVE/STALE/OFFLINE.
                            heroStateView.setText(heroPlainState(
                                    data.optString("to", "").trim().toUpperCase(Locale.US), ""));
                            heroStateView.setTextColor(MUTED);
                        }
                        break;
                    case "text_delta":
                        streamAnswer.append(data.optString("delta", ""));
                        streamAnswerView.setTextColor(TEXT);
                        streamAnswerView.setText(streamAnswer.toString());
                        scrollChatToBottom();
                        break;
                    case "answer_partial":
                        streamAnswerView.setTextColor(TEXT);
                        streamAnswerView.setText(data.optString("text", ""));
                        scrollChatToBottom();
                        break;
                    case "answer_final":
                        streamFinalText = data.optString("text", "");
                        streamAnswerView.setTextColor(TEXT);
                        streamAnswerView.setText(streamFinalText);
                        reconcileStreamCard();
                        if (streamTitleView != null) streamTitleView.setText("HADES");
                        scrollChatToBottom();
                        break;
                    case "tool_execute":
                        streamLogView.setText("tool: " + data.optString("name", ""));
                        break;
                    case "tool_result":
                        streamLogView.setText("tool " + data.optString("name", "")
                                + ": " + data.optString("output", ""));
                        break;
                    case "approval_created":
                        streamLogView.setText(ChatDedup.humanApproval(data.optString("tool", ""), data.optString("summary", "")));
                        refresh();
                        break;
                    case "mission_end":
                        if (streamTitleView != null) streamTitleView.setText("HADES");
                        streamStateView.setText("● misiune încheiată");
                        refresh();
                        break;
                    case "mission_error":
                        streamLogView.setText("eroare: " + data.optString("error", ""));
                        break;
                    default:
                        break;
                }
            });
        } catch (Exception ignored) {
            // eveniment hello / ping: nimic de arătat
        }
    }

    // ---------- mâini: citire ecran + propunere tap ----------

    private boolean handsActive() {
        return HadesAccessibilityService.instance != null;
    }

    private void updateHandsUi() {
        if (handsStatusView == null) return;
        boolean active = handsActive();
        boolean enabled = Status.prefs(this).getBoolean("hands_enabled", true);
        handsStatusView.setText(active
                ? (enabled ? "● Mâini ACTIVE — indicatorul e și în notificări"
                           : "● Serviciu pornit, dar kill-switch-ul e tras")
                : "○ Mâini oprite — activează serviciul Hades din setările Android");
        handsStatusView.setTextColor(active && enabled ? GREEN : MUTED);
        refreshMoreHub();
    }

    private void readScreenAndSend() {
        HadesAccessibilityService svc = HadesAccessibilityService.instance;
        if (svc == null) {
            toast("Activează întâi mâinile din setările Android");
            return;
        }
        if (!Status.paired(this)) {
            needPairing("citirea ecranului cere token");
            return;
        }
        Status.prefs(this).edit().putBoolean("hands_enabled", true).apply();
        updateHandsUi();
        toast("Citesc ecranul…");
        new Thread(() -> {
            JSONObject screen = svc.readScreenJson();
            String result = screen == null ? "eroare: ecran indisponibil"
                    : Status.post(this, "/device/screen", screen);
            runOnUiThread(() -> {
                if (result.startsWith("200")) {
                    toast("Ecran trimis core-ului");
                    renderHandElements(screen);
                } else {
                    toast(coreError(result));
                }
            });
        }).start();
    }

    /** Elementele clickabile citite: fiecare devine propunere de tap prin poartă. */
    private void renderHandElements(JSONObject screen) {
        handsElementsBox.removeAllViews();
        if (screen == null) return;
        lastScreenPackage = screen.optString("package_name", "");
        JSONArray elements = screen.optJSONArray("elements");
        if (elements == null) return;
        int shown = 0;
        for (int i = 0; i < elements.length() && shown < 8; i++) {
            JSONObject el = elements.optJSONObject(i);
            if (el == null || !el.optBoolean("clickable", false)) continue;
            String label = firstNonEmpty(el.optString("text", ""), el.optString("desc", ""));
            if (label.isEmpty() || el.optBoolean("password", false)) continue;
            JSONArray b = el.optJSONArray("bounds");
            if (b == null || b.length() < 4) continue;
            // Doar elemente vizibile pe ecran: bounds valide, înălțime pozitivă.
            if (b.optInt(1) < 0 || b.optInt(3) <= b.optInt(1)) continue;
            final int cx = (b.optInt(0) + b.optInt(2)) / 2;
            final int cy = (b.optInt(1) + b.optInt(3)) / 2;
            final String tapLabel = label.length() > 60 ? label.substring(0, 60) : label;
            Button propose = bigButton("Propune tap: " + tapLabel, false);
            propose.setOnClickListener(v -> proposeTap(cx, cy, tapLabel));
            handsElementsBox.addView(propose);
            shown++;
        }
        if (shown == 0) {
            handsElementsBox.addView(emptyState(
                    "Niciun element clickabil cu text pe ecranul citit."));
        } else {
            handsElementsBox.addView(text(
                    "Tap-ul propus apare ca aprobare în Chat — se execută doar după Aprob cu digest.",
                    14, MUTED, false));
        }
    }

    private void proposeTap(int x, int y, String label) {
        toast("Propun tap-ul prin poartă…");
        new Thread(() -> {
            String result;
            try {
                JSONObject body = new JSONObject();
                body.put("action", "tap");
                body.put("x", x);
                body.put("y", y);
                body.put("label", label);
                body.put("recipient", recipientField == null ? "" : recipientField.getText().toString().trim());
                body.put("payload_text", payloadField == null ? "" : payloadField.getText().toString().trim());
                body.put("effect", "tap pe „" + label + "”");
                body.put("reason", "propus din app după citirea ecranului");
                body.put("package_name", lastScreenPackage);
                result = Status.post(this, "/device/action", body);
            } catch (Exception e) {
                result = "eroare: " + e.getMessage();
            }
            final String r = result;
            runOnUiThread(() -> {
                toast(r.startsWith("202") ? "Tap propus — aprobă-l în Chat" : coreError(r));
                refreshSoon();
            });
        }).start();
    }


    // ---------- identitate + artefacte (v0.7) ----------

    private void renderIdentity(String result) {
        if (identityBox == null) return;
        identityBox.removeAllViews();
        LinearLayout c = card();
        JSONObject body = Status.bodyOf(result);
        if (body == null) {
            c.addView(text("Hades", 20, TEXT, true));
            c.addView(text("gardianul memoriei și al porților — fă pairing ca să vezi setările vii.",
                    16, MUTED, false));
        } else {
            c.addView(text(body.optString("name", "Hades"), 20, TEXT, true));
            c.addView(text(body.optString("vibe", ""), 16, TEXT, false));
            c.addView(text("Model: " + body.optString("model", "?")
                    + " (" + body.optString("model_mode", "?") + ")"
                    + " · buget zilnic: " + body.optLong("budget_daily", 0)
                    + " · tier implicit: " + body.optString("default_tier", "internal")
                    + " · artefacte: " + body.optInt("artifacts", 0), 14, MUTED, false));
            if (budgetField != null && budgetField.getText().toString().trim().isEmpty()) {
                budgetField.setText(String.valueOf(body.optLong("budget_daily", 0)));
            }
            if (tierField != null && tierField.getText().toString().trim().isEmpty()) {
                tierField.setText(body.optString("default_tier", "internal"));
            }
        }
        identityBox.addView(c);
    }

    private void proposeSettings() {
        if (!Status.paired(this)) { needPairing("setările agentului cer token"); return; }
        new Thread(() -> {
            String result;
            try {
                JSONObject body = new JSONObject();
                String b = budgetField.getText().toString().trim();
                if (!b.isEmpty()) body.put("budget_daily", Long.parseLong(b));
                body.put("default_tier", tierField.getText().toString().trim());
                result = Status.post(this, "/settings", body);
            } catch (Exception e) {
                result = "eroare: " + e.getMessage();
            }
            final String r = result;
            runOnUiThread(() -> {
                toast(r.startsWith("202") ? "Setări propuse — aprobă-le în Chat" : coreError(r));
                refreshSoon();
            });
        }).start();
    }

    private void renderArtifacts(String result) {
        if (artifactsBox == null) return;
        artifactsBox.removeAllViews();
        JSONObject body = Status.bodyOf(result);
        JSONArray arr = body == null ? null : body.optJSONArray("artifacts");
        if (arr == null || arr.length() == 0) {
            artifactsBox.addView(emptyState(
                    "Niciun artefact încă. Cere în Chat: „fă un artefact: Titlu | conținut”."));
            return;
        }
        for (int i = 0; i < arr.length(); i++) {
            JSONObject a = arr.optJSONObject(i);
            if (a == null) continue;
            final String id = a.optString("id", "");
            final String title = a.optString("title", "Artefact");
            LinearLayout c = itemCard();
            c.addView(eyebrow("ARTEFACT · " + a.optString("kind", "card"), MUTED));
            c.addView(text(title, 18, TEXT, true));
            c.addView(text(a.optString("created_at", "") + " · " + a.optLong("size", 0) + " bytes",
                    14, MUTED, false));
            Button open = bigButton("Deschide artefactul", true);
            open.setOnClickListener(v -> openArtifact(id, title));
            c.addView(open);
            artifactsBox.addView(c);
        }
    }

    /** HTML-ul vine cu token prin app; WebView-ul nu primește tokenul și nu are JS. */
    private void openArtifact(String id, String title) {
        toast("Deschid artefactul…");
        new Thread(() -> {
            String result = Status.get(this, "/artifacts/" + id);
            runOnUiThread(() -> {
                if (result == null || !result.startsWith("200")) {
                    toast(coreError(result));
                    return;
                }
                String html = result.substring(result.indexOf(' ') + 1);
                LinearLayout root = new LinearLayout(this);
                root.setOrientation(LinearLayout.VERTICAL);
                root.setBackgroundColor(BG);
                Button back = backButton();
                back.setOnClickListener(v -> setContentView(mainRoot));
                root.addView(back);
                WebView wv = new WebView(this);
                WebSettings ws = wv.getSettings();
                ws.setJavaScriptEnabled(false);
                ws.setDomStorageEnabled(false);
                ws.setAllowFileAccess(false);
                ws.setAllowContentAccess(false);
                wv.setWebViewClient(new WebViewClient() {
                    @Override
                    public boolean shouldOverrideUrlLoading(WebView view, String url) {
                        return true; // izolat: nicio navigare din artefact
                    }
                });
                wv.loadDataWithBaseURL(null, html, "text/html", "UTF-8", null);
                root.addView(wv, new LinearLayout.LayoutParams(
                        ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
                setContentView(root);
            });
        }).start();
    }

    // ---------- update din aplicație (v0.8) ----------

    /**
     * Verifică manifestul de pe core. La pornire (manual=false) eșecul e
     * tăcut — se vede doar în card; manual, spune și prin toast.
     */
    private void checkUpdate(boolean manual) {
        if (updateStatusView == null) return;
        if (!Status.paired(this)) {
            updateStatusView.setText("Telefon neconectat — conectează-l ca să primești update-uri.");
            if (manual) needPairing("update-ul cere token");
            return;
        }
        if (!updateBusy.compareAndSet(false, true)) {
            if (manual) toast("O verificare/descărcare de update e deja în curs");
            return;
        }
        updateStatusView.setText("Verific update pe core…");
        if (checkUpdateBtn != null) checkUpdateBtn.setEnabled(false);
        new Thread(() -> {
            Updater.ManifestResult r = Updater.fetchManifest(this);
            runOnUiThread(() -> {
                updateBusy.set(false);
                if (checkUpdateBtn != null) checkUpdateBtn.setEnabled(true);
                if (r.error != null) {
                    updateStatusView.setText("Verificare eșuată: " + r.error);
                    if (manual) toast("Update: " + r.error);
                    return;
                }
                Updater.Manifest m = r.manifest;
                long local = Updater.localVersionCode(this);
                if (m.versionCode <= local) {
                    pendingManifest = null;
                    downloadedApk = null;
                    updateCardBox.removeAllViews();
                    String msg = m.versionCode == local
                            ? "Ești la zi: v" + Updater.localVersionName(this)
                                    + " (versionCode " + local + ") e și pe core."
                            : "Core-ul oferă " + m.displayVersion() + " (versionCode "
                                    + m.versionCode + "), mai veche decât instalata ("
                                    + local + ") — downgrade refuzat, nimic de instalat.";
                    updateStatusView.setText(msg);
                    if (manual) toast(msg);
                    return;
                }
                pendingManifest = m;
                downloadedApk = null;
                renderUpdateAvailable(m);
                updateStatusView.setText("Update disponibil — descarcă-l când vrei; "
                        + "instalarea cere apăsare separată.");
                toast("Versiune nouă " + m.displayVersion()
                        + " disponibilă (Mai mult → Actualizare)");
            });
        }).start();
    }

    /** Cardul „Versiune nouă vX”: changelog, mărime, buton de descărcare. */
    private void renderUpdateAvailable(Updater.Manifest m) {
        refreshMoreHub();
        updateCardBox.removeAllViews();
        LinearLayout c = itemCard();
        c.addView(eyebrow("UPDATE DISPONIBIL", MUTED));
        c.addView(text("Versiune nouă " + m.displayVersion(), 20, TEXT, true));
        String meta = Updater.formatSize(m.size) + " · versionCode " + m.versionCode;
        if (!m.publishedAt.isEmpty()) meta += " · publicat " + m.publishedAt;
        c.addView(text(meta, 15, MUTED, false));
        c.addView(text(m.changelog.isEmpty() ? "(fără changelog)" : m.changelog,
                17, TEXT, false));
        c.addView(text("SHA-256: " + Updater.shortHash(m.sha256), 14, GRAY, false));
        downloadUpdateBtn = bigButton(
                "Descarcă " + m.displayVersion() + " (" + Updater.formatSize(m.size) + ")",
                true);
        downloadUpdateBtn.setOnClickListener(v -> downloadUpdate());
        c.addView(downloadUpdateBtn);
        installUpdateBtn = null;
        updateCardBox.addView(c);
    }

    /** Descarcă + verifică SHA-256 (în Updater). Instalarea e pas separat. */
    private void downloadUpdate() {
        final Updater.Manifest m = pendingManifest;
        if (m == null) {
            toast("Verifică întâi dacă există update");
            return;
        }
        if (!updateBusy.compareAndSet(false, true)) {
            toast("O verificare/descărcare de update e deja în curs");
            return;
        }
        if (downloadUpdateBtn != null) downloadUpdateBtn.setEnabled(false);
        if (checkUpdateBtn != null) checkUpdateBtn.setEnabled(false);
        updateProgress.setProgress(0);
        updateProgress.setVisibility(View.VISIBLE);
        updateStatusView.setText("Descarc " + m.displayVersion() + "…");
        final AtomicInteger lastPct = new AtomicInteger(-1);
        new Thread(() -> {
            try {
                File apk = Updater.download(this, m, (done, total) -> {
                    int pct = total > 0 ? (int) Math.min(100, done * 100 / total) : 0;
                    if (lastPct.getAndSet(pct) != pct) {
                        runOnUiThread(() -> {
                            updateProgress.setProgress(pct);
                            updateStatusView.setText("Descarc " + m.displayVersion() + "… "
                                    + pct + "% (" + Updater.formatSize(done)
                                    + (total > 0 ? " / " + Updater.formatSize(total) : "")
                                    + ")");
                        });
                    }
                });
                runOnUiThread(() -> {
                    updateBusy.set(false);
                    downloadedApk = apk;
                    updateProgress.setProgress(100);
                    if (checkUpdateBtn != null) checkUpdateBtn.setEnabled(true);
                    if (downloadUpdateBtn != null) {
                        downloadUpdateBtn.setText("Descărcat și verificat SHA-256 ✓");
                        downloadUpdateBtn.setEnabled(false);
                    }
                    updateStatusView.setText("Descărcat și verificat SHA-256 ✓ "
                            + "Apasă „Instalează” când ești gata — nimic nu pornește singur.");
                    // Butonul de instalare apare abia după verificarea hash-ului.
                    if (updateCardBox.getChildCount() > 0
                            && updateCardBox.getChildAt(0) instanceof LinearLayout) {
                        LinearLayout c = (LinearLayout) updateCardBox.getChildAt(0);
                        installUpdateBtn = bigButton("Instalează " + m.displayVersion(), true);
                        installUpdateBtn.setOnClickListener(v -> installUpdate());
                        c.addView(installUpdateBtn);
                    }
                    toast("Update descărcat și verificat — apasă Instalează");
                });
            } catch (Exception e) {
                runOnUiThread(() -> {
                    updateBusy.set(false);
                    downloadedApk = null;
                    updateProgress.setVisibility(View.GONE);
                    if (checkUpdateBtn != null) checkUpdateBtn.setEnabled(true);
                    if (downloadUpdateBtn != null) {
                        downloadUpdateBtn.setEnabled(true);
                        downloadUpdateBtn.setText("Încearcă din nou descărcarea");
                    }
                    updateStatusView.setText("Descărcare eșuată: " + e.getMessage());
                    toast("Update: " + e.getMessage());
                });
            }
        }).start();
    }

    /**
     * Instalarea pornește DOAR aici, la apăsarea explicită a lui Lord.
     * Fără permisiunea „instalează aplicații necunoscute” explicăm și
     * trimitem în setările Android pentru Hades; fișierul verificat rămâne
     * în cache, după permisiune se apasă din nou „Instalează”.
     */
    private void installUpdate() {
        final Updater.Manifest m = pendingManifest;
        final File apk = downloadedApk;
        if (m == null || apk == null) {
            toast("Descarcă întâi update-ul (se verifică SHA-256)");
            return;
        }
        if (!Updater.canInstall(this)) {
            updateStatusView.setText("Android cere permisiunea „instalează aplicații "
                    + "necunoscute” pentru Hades ca să-și poată instala propriul update. "
                    + "Activeaz-o în setări, revino și apasă din nou „Instalează” — "
                    + "fișierul verificat rămâne în cache.");
            toast("Permite instalarea pentru Hades în setările Android");
            try {
                Intent i = new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES,
                        android.net.Uri.parse("package:" + getPackageName()));
                startActivity(i);
            } catch (Exception e) {
                try {
                    startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES));
                } catch (Exception e2) {
                    toast("Nu pot deschide setările de instalare");
                }
            }
            return;
        }
        if (!updateBusy.compareAndSet(false, true)) {
            toast("O operație de update e deja în curs");
            return;
        }
        if (installUpdateBtn != null) installUpdateBtn.setEnabled(false);
        updateStatusView.setText("Pregătesc instalarea " + m.displayVersion()
                + "… confirmă în ecranul Android.");
        new Thread(() -> {
            try {
                Updater.install(this, m, apk);
                runOnUiThread(() -> {
                    updateBusy.set(false);
                    updateStatusView.setText("Instalarea a pornit — confirmă în ecranul "
                            + "Android. După update, redeschide Hades.");
                });
            } catch (Exception e) {
                runOnUiThread(() -> {
                    updateBusy.set(false);
                    if (installUpdateBtn != null) installUpdateBtn.setEnabled(true);
                    updateStatusView.setText("Instalare eșuată: " + e.getMessage());
                    toast("Update: " + e.getMessage());
                });
            }
        }).start();
    }

    /** Rezultatul raportat de InstallResultReceiver, afișat o dată în card. */
    private void showInstallStatusIfNew() {
        if (updateStatusView == null) return;
        long at = Status.prefs(this).getLong("update_install_status_at", 0);
        if (at > lastInstallStatusShownAt) {
            lastInstallStatusShownAt = at;
            String text = Status.prefs(this).getString("update_install_status", "");
            if (text != null && !text.isEmpty()) {
                updateStatusView.setText(text);
                // Anulat/eșuat în ecranul Android = poate încerca din nou,
                // fișierul verificat e tot în cache.
                if (text.startsWith("Instalare eșuată") && installUpdateBtn != null) {
                    installUpdateBtn.setEnabled(true);
                }
            }
        }
    }

    private void toast(String s) {
        Toast.makeText(this, s, Toast.LENGTH_SHORT).show();
    }
}
