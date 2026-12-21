package io.github.danielsmk.hades;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.ServiceInfo;
import android.net.Uri;
import android.os.Build;
import android.os.Handler;
import android.os.HandlerThread;
import android.os.IBinder;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.HashSet;
import java.util.Set;

/**
 * Ușor foreground service care la 15s:
 *  - ia /status autentificat, notifică aprobările noi cu textul exact din /approvals/:id;
 *  - ia /device/actions/pending și execută tap/swipe prin serviciul de accesibilitate, apoi ACK.
 * Fără token se oprește singur.
 */
public class ApprovalWatcherService extends Service {

    static final String CHANNEL_APPROVALS = "aprobari";
    private static final String CHANNEL_WATCH = "hades_watch";
    private static final int NOTIF_WATCH = 0x4840;
    private static final long POLL_MS = 15000L;
    private static final String KEY_NOTIFIED = "approvals_notified";

    private HandlerThread thread;
    private Handler handler;
    private volatile boolean running = false;

    private final Runnable pollTask = new Runnable() {
        @Override
        public void run() {
            if (!running) return;
            try {
                pollOnce();
            } catch (Exception ignored) {
            }
            if (running && handler != null) handler.postDelayed(this, POLL_MS);
        }
    };

    @Override
    public void onCreate() {
        super.onCreate();
        createChannels();
        startForegroundCompat();
        thread = new HandlerThread("hades-watch");
        thread.start();
        handler = new Handler(thread.getLooper());
        running = true;
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        if (!Status.paired(this)) {
            // Fără token nu are ce urmări.
            stopSelf();
            return START_NOT_STICKY;
        }
        if (handler != null) {
            handler.removeCallbacks(pollTask);
            handler.post(pollTask);
        }
        return START_STICKY;
    }

    @Override
    public void onDestroy() {
        running = false;
        if (handler != null) handler.removeCallbacksAndMessages(null);
        if (thread != null) thread.quitSafely();
        handler = null;
        thread = null;
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    // ---------- notificări ----------

    private void createChannels() {
        if (Build.VERSION.SDK_INT < 26) return;
        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return;
        NotificationChannel approvals = new NotificationChannel(
                CHANNEL_APPROVALS, "Aprobări", NotificationManager.IMPORTANCE_HIGH);
        approvals.setDescription("Cereri de aprobare de la Hades");
        nm.createNotificationChannel(approvals);
        NotificationChannel watch = new NotificationChannel(
                CHANNEL_WATCH, "Urmărire Hades", NotificationManager.IMPORTANCE_LOW);
        watch.setShowBadge(false);
        nm.createNotificationChannel(watch);
    }

    private void startForegroundCompat() {
        Notification n = buildWatchNotification();
        if (Build.VERSION.SDK_INT >= 29) {
            startForeground(NOTIF_WATCH, n, ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        } else {
            startForeground(NOTIF_WATCH, n);
        }
    }

    private Notification buildWatchNotification() {
        Intent open = new Intent(this, MainActivity.class)
                .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(this, 0x4840, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        Notification.Builder b = builder(CHANNEL_WATCH);
        b.setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle("Hades urmărește în fundal")
                .setContentText("Aprobări și comenzi pentru telefon")
                .setOngoing(true)
                .setGroup("hades_watch")
                .setContentIntent(pi);
        return b.build();
    }

    private Notification.Builder builder(String channel) {
        if (Build.VERSION.SDK_INT >= 26) return new Notification.Builder(this, channel);
        return new Notification.Builder(this);
    }

    /** Id stabil de notificare pentru o aprobare. */
    static int notifIdFor(String id) {
        return 0x5000 + (id == null ? 0 : (id.hashCode() & 0x0FFFFFFF));
    }

    static void cancelApproval(Context c, String id) {
        try {
            NotificationManager nm = (NotificationManager) c.getSystemService(Context.NOTIFICATION_SERVICE);
            if (nm != null) nm.cancel(notifIdFor(id));
        } catch (Exception ignored) {
        }
    }

    static void forgetNotified(Context c, String id) {
        SharedPreferences p = Status.prefs(c);
        Set<String> set = new HashSet<>(p.getStringSet(KEY_NOTIFIED, new HashSet<String>()));
        if (set.remove(id)) p.edit().putStringSet(KEY_NOTIFIED, set).apply();
    }

    // ---------- poll ----------

    private void pollOnce() {
        if (!Status.paired(this)) {
            stopSelf();
            return;
        }
        pollApprovals();
        pollActions();
    }

    private void pollApprovals() {
        String res = Status.get(this, "/status");
        if (codeOf(res) != 200) return;
        JSONObject st = Status.bodyOf(res);
        if (st == null) return;

        SharedPreferences prefs = Status.prefs(this);
        Set<String> notified = new HashSet<>(prefs.getStringSet(KEY_NOTIFIED, new HashSet<String>()));
        JSONArray arr = st.optJSONArray("approvals");
        Set<String> stillPending = new HashSet<>();

        if (arr != null) {
            for (int i = 0; i < arr.length(); i++) {
                JSONObject a = arr.optJSONObject(i);
                if (a == null) continue;
                String id = a.optString("id", "");
                if (id.isEmpty()) continue;
                stillPending.add(id);
                if (notified.contains(id)) continue;
                String tool = a.optString("tool", "Hades");
                if (notifyApproval(id, tool)) notified.add(id);
            }
        }

        // Curățăm aprobările care nu mai sunt pending.
        for (String old : new HashSet<>(notified)) {
            if (!stillPending.contains(old)) {
                notified.remove(old);
                cancelApproval(this, old);
            }
        }
        prefs.edit().putStringSet(KEY_NOTIFIED, notified).apply();
    }

    /** Ia textul exact + digestul; notifică doar dacă detaliul e disponibil. */
    private boolean notifyApproval(String id, String tool) {
        JSONObject detail = Status.bodyOf(Status.get(this, "/approvals/" + Uri.encode(id)));
        if (detail == null) return false;
        String text = detail.optString("text", "");
        if (text.isEmpty()) return false;

        Intent open = new Intent(this, MainActivity.class)
                .setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent content = PendingIntent.getActivity(this, notifIdFor(id), open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent approve = new Intent(this, ApprovalActionReceiver.class)
                .setAction(ApprovalActionReceiver.ACTION_DECIDE)
                .putExtra(ApprovalActionReceiver.EXTRA_ID, id)
                .putExtra(ApprovalActionReceiver.EXTRA_DECISION, "approve");
        PendingIntent pa = PendingIntent.getBroadcast(this, notifIdFor(id) * 2 + 1, approve,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Intent reject = new Intent(this, ApprovalActionReceiver.class)
                .setAction(ApprovalActionReceiver.ACTION_DECIDE)
                .putExtra(ApprovalActionReceiver.EXTRA_ID, id)
                .putExtra(ApprovalActionReceiver.EXTRA_DECISION, "reject");
        PendingIntent pr = PendingIntent.getBroadcast(this, notifIdFor(id) * 2 + 2, reject,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);

        Notification.Builder b = builder(CHANNEL_APPROVALS);
        b.setSmallIcon(android.R.drawable.ic_dialog_info)
                .setContentTitle("Aprobare: " + tool)
                .setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text))
                .setAutoCancel(true)
                .setGroup("hades_aprobari")
                .setContentIntent(content)
                .addAction(new Notification.Action.Builder(
                        android.R.drawable.ic_menu_send, "Aprob o dată", pa).build())
                .addAction(new Notification.Action.Builder(
                        android.R.drawable.ic_menu_close_clear_cancel, "Refuz", pr).build());

        NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
        if (nm == null) return false;
        nm.notify(notifIdFor(id), b.build());
        return true;
    }

    /** Comenzi tap/swipe din core; executate doar cu mâini active + enabled. */
    private void pollActions() {
        if (!Status.prefs(this).getBoolean(HadesAccessibilityService.PREFS_KEY_ENABLED, false)) return;
        HadesAccessibilityService svc = HadesAccessibilityService.instance;
        if (svc == null) return;

        String res = Status.get(this, "/device/actions/pending");
        if (codeOf(res) != 200) return;
        JSONObject body = Status.bodyOf(res);
        JSONArray actions = body == null ? null : body.optJSONArray("actions");
        if (actions == null) return;

        for (int i = 0; i < actions.length(); i++) {
            JSONObject a = actions.optJSONObject(i);
            if (a == null) continue;
            String id = a.optString("id", "");
            if (id.isEmpty()) continue;
            JSONObject args = a.optJSONObject("args");
            String type = args == null ? "" : args.optString("action", "");

            // open_app: fără gest — revalidare pachet exact, kill-switch,
            // launch intent, apoi stare post-acțiune = ținta în prim-plan.
            if ("open_app".equals(type)) {
                HandsGate.Verdict ov = HandsGate.validateOpenApp(args);
                if (!ov.ok) { invalidate(id, ov); continue; }
                if (!Status.prefs(this).getBoolean(
                        HadesAccessibilityService.PREFS_KEY_ENABLED, false)) {
                    ack(id, false, "kill-switch activ înainte de open_app — anulat",
                            false, false, "");
                    continue;
                }
                String pkg = args.optString("package_name", "");
                Intent launch = getPackageManager().getLaunchIntentForPackage(pkg);
                if (launch == null) {
                    ack(id, false, "aplicația " + pkg + " nu e instalată / fără launch intent",
                            false, false, "");
                    continue;
                }
                launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                try {
                    startActivity(launch);
                } catch (Exception e) {
                    ack(id, false, "eroare launch: " + e.getMessage(), false, false, "");
                    continue;
                }
                try { Thread.sleep(1500L); } catch (InterruptedException e) {
                    Thread.currentThread().interrupt();
                }
                JSONObject after = svc.readScreenJson();
                String fg = after == null ? "" : after.optString("package_name", "");
                boolean ok = pkg.equals(fg);
                ack(id, ok,
                        ok ? "open_app revalidat + lansat + țintă în prim-plan (" + fg + ")"
                           : "open_app lansat, dar prim-planul e " + fg + " ≠ " + pkg,
                        true, ok, fg);
                continue;
            }

            // 1) Gate TOCTOU: recitim ecranul și revalidăm pachetul
            //    obligatoriu + destinatar/text exact + nod clicabil unic
            //    față de aprobarea cu digest. Diferență = invalidare, 0 gesturi.
            JSONObject validatedScreen = svc.readScreenJson();
            HandsGate.Verdict verdict = HandsGate.revalidate(args, validatedScreen);
            if (!verdict.ok) {
                invalidate(id, verdict);
                continue;
            }

            // 2) Imediat înainte de dispatch: recitim fereastra. Schimbare
            //    de pachet/fereastră sau orice diferență între validare și
            //    gest = anulare + invalidare, 0 gesturi pe aprobarea veche.
            //    Kill-switch-ul se reverifică tot aici.
            if (!Status.prefs(this).getBoolean(
                    HadesAccessibilityService.PREFS_KEY_ENABLED, false)) {
                ack(id, false, "kill-switch activ înainte de gest — anulat, fără execuție",
                        false, false, "");
                continue;
            }
            JSONObject freshScreen = svc.readScreenJson();
            HandsGate.Verdict fresh = HandsGate.revalidate(args, freshScreen);
            if (!fresh.ok || !HandsGate.sameWindow(validatedScreen, freshScreen)) {
                if (fresh.ok) {
                    fresh.ok = false;
                    fresh.detail = "fereastra s-a schimbat între validare și dispatch"
                            + " — anulat + invalidat, 0 gesturi";
                }
                invalidate(id, fresh);
                continue;
            }

            // 3) Gestul: așteptăm callback-ul. Dispatch acceptat ≠ efect;
            //    doar COMPLETED continuă spre verificarea post-acțiune.
            HadesAccessibilityService.GestureOutcome outcome;
            try {
                if ("tap".equals(type)) {
                    outcome = svc.performTap((float) args.optDouble("x", 0),
                            (float) args.optDouble("y", 0));
                } else if ("swipe".equals(type)) {
                    outcome = svc.performSwipe((float) args.optDouble("x", 0),
                            (float) args.optDouble("y", 0),
                            (float) args.optDouble("x2", 0), (float) args.optDouble("y2", 0));
                } else {
                    ack(id, false, "acțiune necunoscută: " + type, false, false, "");
                    continue;
                }
            } catch (Exception e) {
                ack(id, false, "eroare gest: " + e.getMessage(), false, false, "");
                continue;
            }
            if (outcome != HadesAccessibilityService.GestureOutcome.COMPLETED) {
                // Anulat/respins/timeout: ACK de eșec, niciodată succes.
                ack(id, false, "gest " + outcome.name().toLowerCase()
                        + " — fără ACK de succes", false, false, "");
                continue;
            }

            // 4) Stare post-acțiune: recitim ecranul după o pauză scurtă de
            //    așezare a UI-ului. Succes doar dacă efectul e observabil;
            //    altfel ACK de eșec (fără retry care ar dubla efectul).
            try {
                Thread.sleep(600L);
            } catch (InterruptedException e) {
                Thread.currentThread().interrupt();
            }
            HandsGate.Verdict post = HandsGate.verifyPostState(
                    args, freshScreen, svc.readScreenJson());
            ack(id, post.ok,
                    (post.ok ? "revalidat + gest completed + " : "gest completed, dar ")
                            + post.detail,
                    true, post.ok, post.currentPackage);
        }
    }

    /** Invalidare TOCTOU: aprobarea veche moare, core-ul cere una nouă. */
    private void invalidate(String id, HandsGate.Verdict verdict) {
        try {
            JSONObject inv = new JSONObject();
            inv.put("recipient", verdict.currentRecipient);
            inv.put("payload_text", verdict.currentPayload);
            inv.put("package_name", verdict.currentPackage);
            inv.put("detail", verdict.detail);
            Status.post(this, "/device/actions/" + Uri.encode(id) + "/invalidate", inv);
        } catch (Exception ignored) {
        }
    }

    /**
     * ACK cu dovada B4: succesul cere gesture_completed (callback) +
     * post_state_verified + pachetul post-acțiune; core-ul respinge
     * succesul fără dovadă.
     */
    private void ack(String id, boolean ok, String detail,
                     boolean gestureCompleted, boolean postStateVerified,
                     String postPackage) {
        try {
            JSONObject ack = new JSONObject();
            ack.put("ok", ok);
            ack.put("detail", detail);
            ack.put("gesture_completed", gestureCompleted);
            ack.put("post_state_verified", postStateVerified);
            ack.put("post_package_name", postPackage == null ? "" : postPackage);
            Status.post(this, "/device/actions/" + Uri.encode(id) + "/ack", ack);
        } catch (Exception ignored) {
        }
    }

    private static int codeOf(String result) {
        if (result == null) return -1;
        int sp = result.indexOf(' ');
        if (sp <= 0) return -1;
        try {
            return Integer.parseInt(result.substring(0, sp));
        } catch (Exception e) {
            return -1;
        }
    }
}
