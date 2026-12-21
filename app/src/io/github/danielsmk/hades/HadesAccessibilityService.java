package io.github.danielsmk.hades;

import android.accessibilityservice.AccessibilityService;
import android.accessibilityservice.GestureDescription;
import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.graphics.Path;
import android.graphics.Rect;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.view.accessibility.AccessibilityEvent;
import android.view.accessibility.AccessibilityNodeInfo;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;

/**
 * „Mâinile Hades": citește ecranul (fără parole) și execută tap/swipe.
 * Fără rețea aici — execuția vine din ApprovalWatcherService.
 */
public class HadesAccessibilityService extends AccessibilityService {

    /** Instanța activă; null când serviciul e oprit. */
    static volatile HadesAccessibilityService instance;

    static final String PREFS_KEY_ENABLED = "hands_enabled";
    static final String PREFS_KEY_ACTIVE = "hands_active";
    static final String MASK = "[parolă mascată]";
    static final int MAX_ELEMENTS = 300;

    private static final String CHANNEL_HANDS = "hades_hands";
    private static final int NOTIF_HANDS = 0x4841;

    @Override
    protected void onServiceConnected() {
        super.onServiceConnected();
        instance = this;
        Status.prefs(this).edit().putBoolean(PREFS_KEY_ACTIVE, true)
                .putBoolean(PREFS_KEY_ENABLED, true).apply();
        postPersistentNotification();
    }

    @Override
    public boolean onUnbind(Intent intent) {
        cleanup();
        return super.onUnbind(intent);
    }

    @Override
    public void onDestroy() {
        cleanup();
        super.onDestroy();
    }

    private void cleanup() {
        instance = null;
        Status.prefs(this).edit().putBoolean(PREFS_KEY_ACTIVE, false).apply();
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(NOTIF_HANDS);
        } catch (Exception ignored) {
        }
    }

    private void postPersistentNotification() {
        try {
            NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm == null) return;
            if (Build.VERSION.SDK_INT >= 26) {
                NotificationChannel ch = new NotificationChannel(
                        CHANNEL_HANDS, "Mâini Hades", NotificationManager.IMPORTANCE_LOW);
                ch.setShowBadge(false);
                nm.createNotificationChannel(ch);
            }
            Intent open = new Intent(this, MainActivity.class)
                    .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
            PendingIntent pi = PendingIntent.getActivity(this, 0x4841, open,
                    PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
            Notification.Builder b = Build.VERSION.SDK_INT >= 26
                    ? new Notification.Builder(this, CHANNEL_HANDS)
                    : new Notification.Builder(this);
            b.setSmallIcon(android.R.drawable.ic_dialog_info)
                    .setContentTitle("Mâini Hades active")
                    .setContentText("Poate citi ecranul și executa tap/swipe la cerere")
                    .setOngoing(true)
                    .setGroup("hades_hands")
                    .setContentIntent(pi);
            nm.notify(NOTIF_HANDS, b.build());
        } catch (Exception ignored) {
        }
    }

    @Override
    public void onAccessibilityEvent(AccessibilityEvent event) {
        // Nu ascultăm evenimente; citim la cerere prin readScreenJson().
    }

    @Override
    public void onInterrupt() {
    }

    /** Metadata-only window proof; contains no page text and never grants consent. */
    public JSONObject probeBrowserWindow() {
        try {
            AccessibilityNodeInfo root = getRootInActiveWindow();
            if (root == null || !getPackageName().toString().contentEquals(root.getPackageName())) return null;
            int windowId = root.getWindowId();
            if (windowId < 0) return null;
            JSONObject out = new JSONObject();
            out.put("package_name", str(root.getPackageName()));
            out.put("window_id", windowId);
            return out;
        } catch (Exception failure) {
            return null;
        }
    }

    /** Browser-only capture after an explicit native consent token, with address node removed. */
    public JSONObject readBrowserScreenJson(int expectedWindowId) {
        JSONArray elements = new JSONArray();
        try {
            AccessibilityNodeInfo root = getRootInActiveWindow();
            if (root == null || !getPackageName().toString().contentEquals(root.getPackageName())
                    || root.getWindowId() != expectedWindowId) return null;
            JSONObject out = new JSONObject();
            out.put("package_name", str(root.getPackageName()));
            out.put("window_id", root.getWindowId());
            collect(root, elements, new int[]{0}, true);
            AccessibilityNodeInfo after = getRootInActiveWindow();
            if (after == null || !getPackageName().toString().contentEquals(after.getPackageName())
                    || after.getWindowId() != expectedWindowId) return null;
            out.put("elements", elements);
            return out;
        } catch (Exception failure) {
            return null;
        }
    }

    /** Ecranul curent ca JSON {package_name, elements:[...]} sau null fără fereastră activă. */
    public JSONObject readScreenJson() {
        JSONObject out = new JSONObject();
        JSONArray elements = new JSONArray();
        try {
            AccessibilityNodeInfo root = getRootInActiveWindow();
            out.put("package_name", root != null ? str(root.getPackageName()) : "");
            // Identitatea ferestrei: gate-ul compară window_id între
            // validare și dispatch (dialog/fereastră nouă = anulare).
            out.put("window_id", root != null ? root.getWindowId() : -1);
            if (root != null) {
                int[] count = new int[]{0};
                collect(root, elements, count, false);
            }
            out.put("elements", elements);
            return out;
        } catch (Exception e) {
            return null;
        }
    }

    /** Parcurgere recursivă, plafonată la MAX_ELEMENTS; parolele sunt mascate. */
    private void collect(AccessibilityNodeInfo node, JSONArray out, int[] count, boolean redactAddress) {
        if (node == null || count[0] >= MAX_ELEMENTS) return;
        if (redactAddress && BrowserScreenRedactor.excludeNode(str(node.getViewIdResourceName()))) return;
        count[0]++;
        try {
            boolean pwd = node.isPassword();
            String text = str(node.getText());
            String desc = str(node.getContentDescription());
            if (pwd) {
                // Niciodată nu scoatem conținutul unui câmp parolă.
                text = MASK;
                desc = MASK;
            }
            JSONObject el = new JSONObject();
            el.put("text", text);
            el.put("desc", desc);
            el.put("class_name", str(node.getClassName()));
            el.put("clickable", node.isClickable());
            el.put("enabled", node.isEnabled());
            el.put("visible", node.isVisibleToUser());
            el.put("checked", node.isChecked());
            el.put("selected", node.isSelected());
            el.put("focused", node.isFocused());
            el.put("editable", node.isEditable());
            el.put("password", pwd);
            Rect r = new Rect();
            node.getBoundsInScreen(r);
            JSONArray bounds = new JSONArray();
            bounds.put(r.left);
            bounds.put(r.top);
            bounds.put(r.right);
            bounds.put(r.bottom);
            el.put("bounds", bounds);
            out.put(el);

            int n = node.getChildCount();
            for (int i = 0; i < n && count[0] < MAX_ELEMENTS; i++) {
                AccessibilityNodeInfo child = null;
                try {
                    child = node.getChild(i);
                } catch (Exception ignored) {
                }
                if (child != null) collect(child, out, count, redactAddress);
            }
        } catch (Exception ignored) {
        }
    }

    private static String str(CharSequence cs) {
        return cs == null ? "" : cs.toString();
    }

    /** Rezultatul gestului, din callback — nu din acceptarea dispatch-ului. */
    enum GestureOutcome { COMPLETED, CANCELLED, REJECTED, TIMEOUT }

    private static final long GESTURE_TIMEOUT_MS = 3000L;

    /**
     * Expediază gestul și așteaptă callback-ul (completed/cancelled) pe
     * thread-ul apelant (watcher), cu timeout. B4: dispatch acceptat ≠
     * efect — doar COMPLETED poate duce, după verificarea post-acțiune,
     * la ACK de succes. REJECTED = dispatchGesture a refuzat din start.
     */
    private GestureOutcome dispatchAndWait(GestureDescription g) {
        final CountDownLatch latch = new CountDownLatch(1);
        final GestureOutcome[] result = new GestureOutcome[]{GestureOutcome.TIMEOUT};
        boolean accepted;
        try {
            accepted = dispatchGesture(g, new GestureResultCallback() {
                @Override
                public void onCompleted(GestureDescription gestureDescription) {
                    result[0] = GestureOutcome.COMPLETED;
                    latch.countDown();
                }

                @Override
                public void onCancelled(GestureDescription gestureDescription) {
                    result[0] = GestureOutcome.CANCELLED;
                    latch.countDown();
                }
            }, new Handler(Looper.getMainLooper()));
        } catch (Exception e) {
            return GestureOutcome.REJECTED;
        }
        if (!accepted) return GestureOutcome.REJECTED;
        try {
            if (!latch.await(GESTURE_TIMEOUT_MS, TimeUnit.MILLISECONDS)) {
                return GestureOutcome.TIMEOUT;
            }
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return GestureOutcome.TIMEOUT;
        }
        return result[0];
    }

    /** Tap la (x,y); întoarce outcome-ul din callback, nu acceptarea. */
    public GestureOutcome performTap(float x, float y) {
        try {
            Path p = new Path();
            p.moveTo(x, y);
            GestureDescription.StrokeDescription stroke =
                    new GestureDescription.StrokeDescription(p, 0, 60);
            GestureDescription g = new GestureDescription.Builder().addStroke(stroke).build();
            return dispatchAndWait(g);
        } catch (Exception e) {
            return GestureOutcome.REJECTED;
        }
    }

    /** Swipe (x,y) -> (x2,y2); outcome din callback. */
    public GestureOutcome performSwipe(float x, float y, float x2, float y2) {
        try {
            Path p = new Path();
            p.moveTo(x, y);
            p.lineTo(x2, y2);
            GestureDescription.StrokeDescription stroke =
                    new GestureDescription.StrokeDescription(p, 0, 300);
            GestureDescription g = new GestureDescription.Builder().addStroke(stroke).build();
            return dispatchAndWait(g);
        } catch (Exception e) {
            return GestureOutcome.REJECTED;
        }
    }

    /** Oprire de urgență: dezactivează serviciul și consimțământul. */
    public void killSwitch() {
        Status.prefs(this).edit()
                .putBoolean(PREFS_KEY_ENABLED, false)
                .putBoolean(PREFS_KEY_ACTIVE, false)
                .apply();
        try {
            disableSelf();
        } catch (Exception ignored) {
        }
    }
}
