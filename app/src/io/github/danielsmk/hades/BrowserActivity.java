package io.github.danielsmk.hades;

import android.app.Activity;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.ServiceConnection;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.Messenger;
import android.os.RemoteException;
import android.os.ResultReceiver;
import android.text.InputType;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.view.ViewGroup;
import android.view.ViewParent;
import android.view.Window;
import android.view.inputmethod.EditorInfo;
import android.webkit.SslErrorHandler;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.net.http.SslError;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONObject;

import java.net.URI;
import java.util.Map;
import java.util.UUID;

/** Static HTTPS browser in the isolated :browser process. */
public final class BrowserActivity extends Activity {
    private static final int BG = Color.BLACK;
    private static final int SURFACE = Color.rgb(33, 33, 33);
    private static final int HAIRLINE = Color.rgb(47, 47, 47);
    private static final int TEXT = Color.WHITE;
    private static final int MUTED = Color.rgb(205, 205, 205);
    private static final int DANGER = Color.rgb(224, 46, 42);
    private static final String SAFETY_COPY = "JavaScript, stocarea DOM și cookie-urile sunt dezactivate. "
            + "Loginul și formularele nu sunt suportate; Hades nu poate completa sau trimite formulare. "
            + "DNS-ul este verificat înainte de conectare, nu fixat: rebinding-ul DNS și accesul la rețele private "
            + "nu sunt complet prevenite.";
    private static final String HANDOFF_COPY = "La apăsare, ecranul accesibil va fi trimis agentului Hades asociat. "
            + "Adresa din bara nativă este exclusă din captură. Handoff-ul cere endpoint Hades HTTPS; endpointul implicit HTTP nu este acceptat.";

    private final Handler mainHandler = new Handler(Looper.getMainLooper());
    private final BrowserHandoffPolicy handoff = new BrowserHandoffPolicy();
    private final Object stateLock = new Object();
    private volatile long navigationEpoch;
    private volatile String navigationTarget = "";
    private volatile String currentUrl = "";
    private volatile boolean pageReady;
    private volatile long allowedMainFrameEpoch = -1;
    private volatile long blockedMainFrameEpoch = -1;
    private volatile boolean activityResumed;
    private volatile boolean windowFocused;
    private volatile boolean accessibilityReady;
    private volatile boolean paired;
    private volatile boolean secureHandoffEndpoint;
    private volatile int accessibilityWindowId = -1;
    private volatile Object windowIdentity;
    private volatile BrowserHandoffPolicy.Token activeToken;
    private volatile String activeRequestId;
    private volatile boolean unavailable;

    private BrowserCookieLease.Token cookieLease;
    private WebView webView;
    private EditText addressField;
    private Button consentButton;
    private Button backButton;
    private Button forwardButton;
    private Button reloadButton;
    private TextView statusView;
    private TextView originView;
    private TextView warningView;
    private LinearLayout browserRoot;
    private Messenger broker;
    private boolean brokerBound;
    private long probeSequence;

    private final ServiceConnection brokerConnection = new ServiceConnection() {
        @Override public void onServiceConnected(ComponentName name, IBinder service) {
            broker = new Messenger(service);
            brokerBound = true;
            requestWindowProbe(null);
        }
        @Override public void onServiceDisconnected(ComponentName name) {
            broker = null;
            brokerBound = false;
            accessibilityReady = false;
            accessibilityWindowId = -1;
            revokeActive("Legătura Hades s-a închis.");
            refreshConsentButton();
        }
    };

    @Override
    protected void onCreate(Bundle state) {
        super.onCreate(state);
        getWindow().setStatusBarColor(BG);
        getWindow().setNavigationBarColor(BG);
        getWindow().setSoftInputMode(android.view.WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        if (Build.VERSION.SDK_INT < 28) {
            showUnavailable("Browser necesită Android 9 sau o versiune mai nouă.");
            return;
        }
        if (!BrowserRuntime.isReady()) {
            showUnavailable(BrowserRuntime.failureMessage());
            return;
        }
        if (!acquireCookieLease()) return;
        buildBrowserUi();
        Intent intent = new Intent(this, BrowserCaptureService.class);
        try {
            brokerBound = bindService(intent, brokerConnection, Context.BIND_AUTO_CREATE);
            if (!brokerBound) setNativeStatus("Handoff Hades indisponibil; pagina nu poate fi trimisă.", DANGER);
        } catch (Exception failure) {
            brokerBound = false;
            setNativeStatus("Handoff Hades indisponibil; pagina nu poate fi trimisă.", DANGER);
        }
    }

    private boolean acquireCookieLease() {
        if (cookieLease != null) return true;
        try {
            cookieLease = BrowserRuntime.acquireCookieLease();
            return true;
        } catch (Exception failure) {
            BrowserRuntime.markUnavailable(failure);
            unavailable = true;
            showUnavailable("Browser blocat: politica cookie-urilor nu a putut fi aplicată.");
            return false;
        }
    }

    private void buildBrowserUi() {
        browserRoot = new LinearLayout(this);
        browserRoot.setOrientation(LinearLayout.VERTICAL);
        browserRoot.setBackgroundColor(BG);
        browserRoot.setPadding(dp(12), dp(8), dp(12), dp(8));

        LinearLayout heading = new LinearLayout(this);
        heading.setGravity(Gravity.CENTER_VERTICAL);
        TextView title = new TextView(this);
        title.setText("Browser");
        title.setTextColor(TEXT);
        title.setTextSize(22);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        heading.addView(title, new LinearLayout.LayoutParams(0, ViewGroup.LayoutParams.WRAP_CONTENT, 1f));
        Button close = button("Închide", false);
        close.setOnClickListener(view -> finish());
        heading.addView(close, new LinearLayout.LayoutParams(dp(104), dp(48)));
        browserRoot.addView(heading);

        LinearLayout addressRow = new LinearLayout(this);
        addressRow.setGravity(Gravity.CENTER_VERTICAL);
        addressField = new EditText(this);
        addressField.setId(R.id.browser_address);
        addressField.setSingleLine(true);
        addressField.setHint("Adresă HTTPS publică");
        addressField.setHintTextColor(Color.rgb(143, 143, 143));
        addressField.setTextColor(TEXT);
        addressField.setTextSize(16);
        addressField.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
        addressField.setImeOptions(EditorInfo.IME_ACTION_GO);
        addressField.setSelectAllOnFocus(false);
        addressField.setPadding(dp(14), dp(8), dp(14), dp(8));
        addressField.setBackground(surfaceBackground());
        addressRow.addView(addressField, new LinearLayout.LayoutParams(0, dp(52), 1f));
        Button open = button("Deschide", true);
        LinearLayout.LayoutParams openLp = new LinearLayout.LayoutParams(dp(104), dp(52));
        openLp.setMargins(dp(8), 0, 0, 0);
        addressRow.addView(open, openLp);
        open.setOnClickListener(view -> openAddress());
        addressField.setOnEditorActionListener((textView, actionId, event) -> {
            boolean enter = event != null && event.getKeyCode() == KeyEvent.KEYCODE_ENTER
                    && event.getAction() == KeyEvent.ACTION_DOWN;
            if (actionId == EditorInfo.IME_ACTION_GO || enter) {
                openAddress();
                return true;
            }
            return false;
        });
        browserRoot.addView(addressRow, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        LinearLayout controls = new LinearLayout(this);
        controls.setGravity(Gravity.CENTER_VERTICAL);
        backButton = button("Înapoi", false);
        forwardButton = button("Înainte", false);
        reloadButton = button("Reîncarcă", false);
        LinearLayout.LayoutParams ctl = new LinearLayout.LayoutParams(0, dp(48), 1f);
        ctl.setMargins(0, dp(6), dp(5), 0);
        controls.addView(backButton, ctl);
        LinearLayout.LayoutParams ctl2 = new LinearLayout.LayoutParams(0, dp(48), 1f);
        ctl2.setMargins(dp(3), dp(6), dp(3), 0);
        controls.addView(forwardButton, ctl2);
        LinearLayout.LayoutParams ctl3 = new LinearLayout.LayoutParams(0, dp(48), 1f);
        ctl3.setMargins(dp(5), dp(6), 0, 0);
        controls.addView(reloadButton, ctl3);
        backButton.setOnClickListener(view -> navigateHistory(false));
        forwardButton.setOnClickListener(view -> navigateHistory(true));
        reloadButton.setOnClickListener(view -> reloadPage());
        browserRoot.addView(controls);

        ScrollView warningScroll = new ScrollView(this);
        warningScroll.setFillViewport(false);
        warningScroll.setVerticalScrollBarEnabled(true);
        warningScroll.setBackground(surfaceBackground());
        warningView = new TextView(this);
        warningView.setText(SAFETY_COPY);
        warningView.setTextColor(MUTED);
        warningView.setTextSize(16);
        warningView.setLineSpacing(dp(2), 1.04f);
        warningView.setPadding(dp(12), dp(10), dp(12), dp(10));
        warningScroll.addView(warningView, new ScrollView.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));
        LinearLayout.LayoutParams warningLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(118));
        warningLp.setMargins(0, dp(8), 0, dp(6));
        browserRoot.addView(warningScroll, warningLp);

        statusView = new TextView(this);
        statusView.setText("Introdu o adresă HTTPS publică și apasă Deschide.");
        statusView.setTextColor(MUTED);
        statusView.setTextSize(16);
        statusView.setPadding(dp(2), dp(3), dp(2), dp(3));
        browserRoot.addView(statusView, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        originView = new TextView(this);
        originView.setText(HANDOFF_COPY);
        originView.setTextColor(MUTED);
        originView.setTextSize(16);
        originView.setLineSpacing(dp(1), 1.0f);
        originView.setPadding(dp(2), dp(2), dp(2), dp(4));
        browserRoot.addView(originView, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT));

        consentButton = button("Capturează pagina o dată", true);
        consentButton.setContentDescription("Capturează pagina o dată");
        consentButton.setMinHeight(dp(52));
        final Button retainedButton = consentButton;
        consentButton.setOnClickListener(clickedView -> onNativeConsentListener(clickedView, retainedButton));
        LinearLayout.LayoutParams consentLp = new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, dp(52));
        consentLp.setMargins(0, dp(4), 0, dp(7));
        browserRoot.addView(consentButton, consentLp);

        webView = new WebView(this);
        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(false);
        settings.setDomStorageEnabled(false);
        settings.setDatabaseEnabled(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);
        settings.setJavaScriptCanOpenWindowsAutomatically(false);
        settings.setSupportMultipleWindows(false);
        settings.setGeolocationEnabled(false);
        settings.setMixedContentMode(WebSettings.MIXED_CONTENT_NEVER_ALLOW);
        settings.setSafeBrowsingEnabled(true);
        settings.setCacheMode(WebSettings.LOAD_NO_CACHE);
        settings.setBuiltInZoomControls(true);
        settings.setDisplayZoomControls(false);
        settings.setLoadsImagesAutomatically(true);
        webView.setWebViewClient(new BrowserClient());
        webView.setDownloadListener((url, userAgent, contentDisposition, mimeType, contentLength) ->
                setNativeStatus("Descărcările nu sunt disponibile în Browser.", MUTED));
        webView.setBackgroundColor(BG);
        browserRoot.addView(webView, new LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT, 0, 1f));
        setContentView(browserRoot);
        refreshNavigationControls();
        refreshConsentButton();
    }

    private void openAddress() {
        if (unavailable || webView == null) return;
        String normalized = normalizeHttpsAddress(addressField.getText().toString());
        if (normalized == null) {
            beginNavigation(addressField.getText().toString().trim());
            setNativeStatus("Doar adrese HTTPS publice sunt acceptate.", DANGER);
            return;
        }
        beginNavigation(normalized);
        webView.loadUrl(normalized);
        addressField.clearFocus();
    }

    private String normalizeHttpsAddress(String raw) {
        String value = raw == null ? "" : raw.trim();
        if (value.isEmpty() || value.length() > 8192) return null;
        if (!value.contains("://")) value = "https://" + value;
        try {
            URI uri = new URI(value);
            if (!"https".equalsIgnoreCase(uri.getScheme()) || uri.getHost() == null
                    || uri.getUserInfo() != null || (uri.getPort() != -1 && uri.getPort() != 443)) return null;
            return uri.toASCIIString();
        } catch (Exception invalid) {
            return null;
        }
    }

    private void navigateHistory(boolean forward) {
        if (webView == null) return;
        if (forward ? webView.canGoForward() : webView.canGoBack()) {
            beginNavigation(webView.getUrl() == null ? currentUrl : webView.getUrl());
            if (forward) webView.goForward(); else webView.goBack();
            refreshNavigationControls();
        }
    }

    private void reloadPage() {
        if (webView == null || currentUrl.isEmpty()) return;
        beginNavigation(webView.getUrl() == null ? currentUrl : webView.getUrl());
        webView.reload();
    }

    private long beginNavigation(String target) {
        final long epoch;
        synchronized (stateLock) {
            if (target != null && target.equals(navigationTarget) && !pageReady) return navigationEpoch;
            navigationEpoch++;
            epoch = navigationEpoch;
            navigationTarget = target == null ? "" : target;
            currentUrl = navigationTarget;
            pageReady = false;
            allowedMainFrameEpoch = -1;
            blockedMainFrameEpoch = -1;
        }
        revokeActive("Navigarea a anulat consimțământul. Apasă din nou numai după încărcare.");
        mainHandler.post(() -> {
            if (epoch != navigationEpoch) return;
            if (addressField != null && target != null) addressField.setText(target);
            setNativeStatus("Se încarcă pagina…", MUTED);
            refreshConsentButton();
        });
        return epoch;
    }

    private void onMainFrameResponse(long epoch, BrowserHttpsTransport.Response response) {
        if (response.blocked) blockedMainFrameEpoch = epoch;
        else allowedMainFrameEpoch = epoch;
        mainHandler.post(() -> {
            if (epoch != navigationEpoch) return;
            if (response.blocked) {
                setNativeStatus("Pagina a fost blocată de politica HTTPS sau conexiunea nu a putut fi verificată.", DANGER);
                return;
            }
            if (!response.finalUrl.isEmpty()) {
                currentUrl = response.finalUrl;
                if (addressField != null) addressField.setText(response.finalUrl);
            }
            setNativeStatus("Pagina se încarcă prin transportul HTTPS verificat.", MUTED);
        });
    }

    private void onNativeConsentListener(View clickedView, View retainedButton) {
        if (clickedView != retainedButton || retainedButton != consentButton || !accessibilityReady
                || !paired || !secureHandoffEndpoint || broker == null || unavailable) return;
        BrowserHandoffPolicy.Snapshot snapshot = snapshot();
        BrowserHandoffPolicy.Token token = handoff.acceptNativeListener(clickedView, retainedButton, snapshot);
        if (token == null) return;
        activeToken = token;
        String requestId = UUID.randomUUID().toString();
        activeRequestId = requestId;
        if (originView != null) originView.setText("Captură în curs · " + token.origin + ". " + HANDOFF_COPY);
        setNativeStatus("Captură în curs", MUTED);
        refreshConsentButton();
        requestWindowProbe((ok, windowId) -> {
            if (!ok || windowId != token.accessibilityWindowId || !isActive(token)) {
                revokeActive("Fereastra s-a schimbat; captura a fost anulată. Apasă din nou.");
                return;
            }
            BrowserHandoffPolicy.Snapshot beforeCapture = snapshot();
            if (!handoff.beginCapture(token, consentButton, beforeCapture)) {
                revokeActive("Consimțământul a expirat înainte de captură. Apasă din nou.");
                return;
            }
            requestCapture(token, requestId);
        });
    }

    private void requestCapture(BrowserHandoffPolicy.Token token, String requestId) {
        Messenger target = broker;
        if (target == null || !isActive(token)) {
            revokeActive("Handoff Hades indisponibil; captura a fost anulată.");
            return;
        }
        ResultReceiver receiver = new ResultReceiver(mainHandler) {
            @Override protected void onReceiveResult(int resultCode, Bundle data) {
                if (!isActive(token) || !requestId.equals(activeRequestId)) return;
                if (resultCode != BrowserCaptureService.RESULT_CAPTURE) {
                    revokeActive(errorFrom(data, "Captura nu este disponibilă."));
                    return;
                }
                int capturedWindow = data.getInt(BrowserCaptureService.EXTRA_WINDOW_ID, -1);
                String screenJson = data.getString(BrowserCaptureService.EXTRA_SCREEN_JSON, "");
                JSONObject screen;
                try {
                    screen = new JSONObject(screenJson);
                } catch (Exception invalid) {
                    revokeActive("Captura nu a putut fi verificată.");
                    return;
                }
                if (!getPackageName().equals(screen.optString("package_name", ""))
                        || capturedWindow != token.accessibilityWindowId
                        || screen.optInt("window_id", -1) != token.accessibilityWindowId
                        || screen.optJSONArray("elements") == null
                        || !handoff.completeCapture(token, capturedWindow)) {
                    revokeActive("Fereastra capturată nu corespunde paginii aprobate.");
                    return;
                }
                requestPrePostProbe(token, requestId, screen, screenJson);
            }
        };
        try {
            BrowserCaptureService.requestCapture(target, requestId, token.accessibilityWindowId, receiver);
        } catch (RemoteException failure) {
            revokeActive("Handoff Hades indisponibil; captura a fost anulată.");
        }
    }

    private void requestPrePostProbe(BrowserHandoffPolicy.Token token, String requestId,
                                     JSONObject screen, String screenJson) {
        requestWindowProbe((ok, windowId) -> {
            if (!ok || windowId != token.accessibilityWindowId || !isActive(token)) {
                revokeActive("Fereastra s-a schimbat după captură; trimiterea a fost anulată.");
                return;
            }
            BrowserHandoffPolicy.Snapshot beforePost = snapshot();
            if (!handoff.beginPost(token, consentButton, beforePost)) {
                revokeActive("Consimțământul a expirat înainte de trimitere. Apasă din nou.");
                return;
            }
            requestPost(token, requestId, screen, screenJson);
        });
    }

    private void requestPost(BrowserHandoffPolicy.Token token, String requestId,
                             JSONObject screen, String screenJson) {
        Messenger target = broker;
        if (target == null || !isActive(token)) {
            revokeActive("Handoff Hades indisponibil; trimiterea a fost anulată.");
            return;
        }
        ResultReceiver receiver = new ResultReceiver(mainHandler) {
            @Override protected void onReceiveResult(int resultCode, Bundle data) {
                if (!isActive(token) || !requestId.equals(activeRequestId)) return;
                String result = resultCode == BrowserCaptureService.RESULT_POST && data != null
                        ? data.getString("result", "eroare: răspuns lipsă") : errorFrom(data, "Trimiterea a eșuat.");
                int statusCode = -1;
                try { statusCode = Integer.parseInt(result.split(" ", 2)[0]); }
                catch (Exception ignored) { }
                boolean success = statusCode >= 200 && statusCode < 300;
                handoff.finish(token);
                activeToken = null;
                activeRequestId = null;
                if (originView != null) originView.setText(HANDOFF_COPY);
                setNativeStatus(success ? "Ecran trimis agentului Hades asociat." : "Trimiterea a eșuat; nu s-a repetat automat.",
                        success ? MUTED : DANGER);
                refreshConsentButton();
            }
        };
        try {
            BrowserCaptureService.requestPost(target, requestId, token.accessibilityWindowId, screenJson, receiver);
        } catch (RemoteException failure) {
            revokeActive("Handoff Hades indisponibil; trimiterea a fost anulată.");
        }
    }

    private interface ProbeCallback { void onResult(boolean ok, int windowId); }

    private void requestWindowProbe(ProbeCallback callback) {
        Messenger target = broker;
        if (target == null) {
            accessibilityReady = false;
            accessibilityWindowId = -1;
            if (callback != null) callback.onResult(false, -1);
            refreshConsentButton();
            return;
        }
        final long sequence = ++probeSequence;
        ResultReceiver receiver = new ResultReceiver(mainHandler) {
            @Override protected void onReceiveResult(int resultCode, Bundle data) {
                if (sequence != probeSequence) {
                    if (callback != null) callback.onResult(false, -1);
                    return;
                }
                boolean ok = resultCode == BrowserCaptureService.RESULT_PROBE && data != null
                        && getPackageName().equals(data.getString("package_name", ""));
                int id = ok ? data.getInt(BrowserCaptureService.EXTRA_WINDOW_ID, -1) : -1;
                if (id < 0) ok = false;
                accessibilityReady = ok;
                accessibilityWindowId = ok ? id : -1;
                paired = ok && data.getBoolean("paired", false);
                secureHandoffEndpoint = ok && data.getBoolean("secure_handoff_endpoint", false);
                if (callback != null) callback.onResult(ok, accessibilityWindowId);
                refreshConsentButton();
                if (!paired && statusView != null && activeToken == null) {
                    setNativeStatus("Fă pairing în Setări înainte de a trimite pagina.", MUTED);
                } else if (paired && !secureHandoffEndpoint && statusView != null && activeToken == null) {
                    setNativeStatus("Endpointul Hades implicit folosește HTTP; Browser acceptă handoff doar prin HTTPS.", DANGER);
                } else if (!accessibilityReady && statusView != null && activeToken == null) {
                    setNativeStatus("Activează serviciul Mâini Hades pentru handoff.", MUTED);
                }
            }
        };
        try {
            BrowserCaptureService.requestProbe(target, receiver);
        } catch (RemoteException failure) {
            accessibilityReady = false;
            accessibilityWindowId = -1;
            if (callback != null) callback.onResult(false, -1);
            refreshConsentButton();
        }
    }

    private BrowserHandoffPolicy.Snapshot snapshot() {
        Object actualWindow = getWindow().getDecorView().getWindowToken();
        Object expectedWindow = windowIdentity;
        boolean sameWindow = actualWindow != null && actualWindow == expectedWindow;
        View button = consentButton;
        boolean attached = button != null && button.isAttachedToWindow();
        boolean outside = attached && nativeButtonOutsideWebView(button);
        return new BrowserHandoffPolicy.Snapshot(button, sameWindow ? expectedWindow : null,
                currentUrl, navigationEpoch, accessibilityWindowId, activityResumed,
                windowFocused && sameWindow, pageReady, attached, outside);
    }

    private boolean nativeButtonOutsideWebView(View button) {
        View decor = getWindow().getDecorView();
        return BrowserViewAncestry.reachesOutsideWebView(button, decor,
                new BrowserViewAncestry.Access<View>() {
                    @Override public View parentOf(View node) {
                        ViewParent parent = node.getParent();
                        return parent instanceof View ? (View) parent : null;
                    }
                    @Override public boolean isWebView(View node) { return node instanceof WebView; }
                });
    }

    private void refreshWindowIdentity() {
        Object actual = getWindow().getDecorView().getWindowToken();
        if (actual != windowIdentity) {
            if (windowIdentity != null) revokeActive("Fereastra Browser s-a schimbat; consimțământul a fost revocat.");
            windowIdentity = actual;
            accessibilityReady = false;
            accessibilityWindowId = -1;
            if (windowFocused && activityResumed) requestWindowProbe(null);
        }
    }

    private boolean isActive(BrowserHandoffPolicy.Token token) {
        return token != null && token == activeToken && handoff.isActive(token);
    }

    private void revokeActive(String message) {
        BrowserHandoffPolicy.Token oldToken = activeToken;
        String requestId = activeRequestId;
        if (oldToken != null) handoff.revoke(oldToken);
        handoff.revokeAll();
        activeToken = null;
        activeRequestId = null;
        if (requestId != null) cancelBrokerRequest(requestId);
        mainHandler.post(() -> {
            if (originView != null) originView.setText(HANDOFF_COPY);
            if (statusView != null && !unavailable) setNativeStatus(message, MUTED);
            refreshConsentButton();
        });
    }

    private void cancelBrokerRequest(String requestId) {
        Messenger target = broker;
        if (target == null) return;
        try { BrowserCaptureService.cancel(target, requestId); }
        catch (RemoteException ignored) { }
    }

    private String errorFrom(Bundle data, String fallback) {
        if (data == null) return fallback;
        String value = data.getString("error", fallback);
        return value == null || value.trim().isEmpty() ? fallback : value;
    }

    private void refreshConsentButton() {
        if (consentButton == null) return;
        boolean enabled = !unavailable && webView != null && pageReady && activityResumed && windowFocused
                && accessibilityReady && paired && secureHandoffEndpoint && broker != null && activeToken == null
                && cookieLease != null && cookieLease.isReleased() == false;
        consentButton.setEnabled(enabled);
        consentButton.setAlpha(enabled ? 1.0f : 0.55f);
        refreshNavigationControls();
    }

    private void refreshNavigationControls() {
        if (backButton != null) backButton.setEnabled(webView != null && webView.canGoBack());
        if (forwardButton != null) forwardButton.setEnabled(webView != null && webView.canGoForward());
        if (reloadButton != null) reloadButton.setEnabled(webView != null && !currentUrl.isEmpty());
    }

    private void setNativeStatus(String text, int color) {
        if (statusView == null) return;
        statusView.setText(text);
        statusView.setTextColor(color);
    }

    private void showUnavailable(String message) {
        unavailable = true;
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(dp(20), dp(24), dp(20), dp(20));
        root.setBackgroundColor(BG);
        TextView title = new TextView(this);
        title.setText("Browser indisponibil");
        title.setTextColor(TEXT);
        title.setTextSize(24);
        title.setTypeface(Typeface.DEFAULT_BOLD);
        root.addView(title);
        TextView body = new TextView(this);
        body.setText(message + "\n\nBrowser-ul nu creează un WebView în acest proces.");
        body.setTextColor(MUTED);
        body.setTextSize(16);
        body.setLineSpacing(dp(2), 1.05f);
        body.setPadding(0, dp(12), 0, dp(18));
        root.addView(body);
        Button close = button("Înapoi", true);
        close.setOnClickListener(view -> finish());
        root.addView(close, new LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(52)));
        setContentView(root);
    }

    @Override
    protected void onStart() {
        super.onStart();
        if (!unavailable && Build.VERSION.SDK_INT >= 28 && !acquireCookieLease()) return;
    }

    @Override
    protected void onResume() {
        super.onResume();
        if (unavailable) return;
        activityResumed = true;
        if (!acquireCookieLease()) return;
        if (webView != null) webView.onResume();
        refreshWindowIdentity();
        if (windowFocused) requestWindowProbe(null);
        refreshConsentButton();
    }

    @Override
    protected void onPause() {
        activityResumed = false;
        revokeActive("Ai părăsit Browser-ul; consimțământul a fost revocat.");
        if (webView != null) webView.onPause();
        refreshConsentButton();
        super.onPause();
    }

    @Override
    protected void onStop() {
        activityResumed = false;
        windowFocused = false;
        revokeActive("Browser-ul nu mai este în prim-plan; apasă din nou după revenire.");
        releaseCookieLease();
        super.onStop();
    }

    private void releaseCookieLease() {
        BrowserCookieLease.Token token = cookieLease;
        if (token == null) return;
        try {
            token.close();
            cookieLease = null;
        } catch (Exception failure) {
            BrowserRuntime.markUnavailable(failure);
            unavailable = true;
            if (statusView != null) setNativeStatus("Eroare la restabilirea setării cookie; Browser-ul a fost oprit.", DANGER);
            if (webView != null) webView.stopLoading();
        }
    }

    @Override
    public void onWindowFocusChanged(boolean hasFocus) {
        super.onWindowFocusChanged(hasFocus);
        windowFocused = hasFocus;
        if (!hasFocus) {
            accessibilityReady = false;
            accessibilityWindowId = -1;
            revokeActive("Fereastra a pierdut focusul; consimțământul a fost revocat.");
        } else if (!unavailable) {
            refreshWindowIdentity();
            requestWindowProbe(null);
        }
        refreshConsentButton();
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) {
            beginNavigation(webView.getUrl() == null ? currentUrl : webView.getUrl());
            webView.goBack();
            return;
        }
        finish();
    }

    @Override
    protected void onDestroy() {
        revokeActive("Browser-ul s-a închis.");
        releaseCookieLease();
        if (brokerBound) {
            try { unbindService(brokerConnection); } catch (Exception ignored) { }
            brokerBound = false;
        }
        broker = null;
        if (webView != null) {
            webView.stopLoading();
            webView.setWebViewClient(null);
            webView.destroy();
            webView = null;
        }
        super.onDestroy();
    }

    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }

    private Button button(String label, boolean primary) {
        Button value = new Button(this);
        value.setText(label);
        value.setTextSize(16);
        value.setTypeface(primary ? Typeface.DEFAULT_BOLD : Typeface.DEFAULT);
        value.setAllCaps(false);
        value.setMinHeight(dp(48));
        value.setTextColor(primary ? Color.BLACK : TEXT);
        value.setBackground(surfaceBackground(primary));
        value.setContentDescription(label);
        return value;
    }

    private GradientDrawable surfaceBackground() { return surfaceBackground(false); }

    private GradientDrawable surfaceBackground(boolean primary) {
        GradientDrawable drawable = new GradientDrawable();
        drawable.setCornerRadius(dp(20));
        drawable.setColor(primary ? Color.WHITE : SURFACE);
        if (!primary) drawable.setStroke(dp(1), HAIRLINE);
        return drawable;
    }

    private final class BrowserClient extends WebViewClient {
        @Override public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (request == null) return true;
            if (!request.isForMainFrame()) return false;
            String target = request.getUrl() == null ? "" : request.getUrl().toString();
            if (normalizeHttpsAddress(target) == null) {
                long epoch = beginNavigation(target);
                blockedMainFrameEpoch = epoch;
                mainHandler.post(() -> setNativeStatus("Doar adrese HTTPS publice sunt acceptate.", DANGER));
                return true;
            }
            beginNavigation(target);
            return false;
        }

        @Override public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            if (request == null || !BrowserRuntime.isReady()) return BrowserRuntime.blocked("Request unavailable");
            boolean mainFrame = request.isForMainFrame();
            String requestUrl = request.getUrl() == null ? "" : request.getUrl().toString();
            long epoch = mainFrame ? beginNavigation(requestUrl) : -1;
            BrowserHttpsTransport.Response response;
            try {
                Map<String, String> headers = request.getRequestHeaders();
                response = BrowserRuntime.transport().fetch(requestUrl, request.getMethod(), headers);
            } catch (Throwable failure) {
                response = new BrowserHttpsTransport.Response(403, "Forbidden",
                        java.util.Collections.singletonMap("Content-Type", "text/plain; charset=utf-8"),
                        new java.io.ByteArrayInputStream(new byte[0]), true, requestUrl);
            }
            if (mainFrame) onMainFrameResponse(epoch, response);
            return BrowserRuntime.toWebResourceResponse(response);
        }

        @Override public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
            super.onPageStarted(view, url, favicon);
            beginNavigation(url);
            refreshNavigationControls();
        }

        @Override public void onPageFinished(WebView view, String url) {
            super.onPageFinished(view, url);
            long epoch = navigationEpoch;
            if (blockedMainFrameEpoch == epoch || allowedMainFrameEpoch != epoch) {
                pageReady = false;
                setNativeStatus("Pagina indisponibilă: cererea nu a trecut verificarea HTTPS.", DANGER);
            } else {
                pageReady = true;
                if (currentUrl.isEmpty()) currentUrl = url == null ? "" : url;
                setNativeStatus("Pagina este gata. Captura rămâne o acțiune separată.", MUTED);
            }
            refreshConsentButton();
        }

        @Override public void onReceivedSslError(WebView view, SslErrorHandler handler, SslError error) {
            if (handler != null) handler.cancel();
            pageReady = false;
            setNativeStatus("Conexiunea TLS nu a putut fi validată; pagina a fost blocată.", DANGER);
            refreshConsentButton();
        }

        @Override public void onReceivedError(WebView view, WebResourceRequest request, WebResourceError error) {
            if (request != null && request.isForMainFrame()) {
                pageReady = false;
                setNativeStatus("Pagina nu s-a putut încărca prin transportul HTTPS.", DANGER);
                refreshConsentButton();
            }
        }

        @Override public void onReceivedHttpError(WebView view, WebResourceRequest request,
                                                  WebResourceResponse response) {
            if (request != null && request.isForMainFrame() && response != null) {
                pageReady = false;
                setNativeStatus("Serverul a răspuns cu eroarea HTTP " + response.getStatusCode() + ".", DANGER);
                refreshConsentButton();
            }
        }

        @Override public boolean onRenderProcessGone(WebView view, android.webkit.RenderProcessGoneDetail detail) {
            pageReady = false;
            revokeActive("Motorul paginii s-a oprit; consimțământul a fost revocat.");
            setNativeStatus("Motorul Browser s-a oprit. Repornește Browser-ul.", DANGER);
            refreshConsentButton();
            return true;
        }
    }
}
