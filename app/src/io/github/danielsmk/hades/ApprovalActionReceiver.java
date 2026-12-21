package io.github.danielsmk.hades;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.widget.Toast;

import org.json.JSONObject;

/**
 * Primește Aprob/Refuz din notificare: ia digestul proaspăt de la core,
 * trimite decizia, anulează notificarea. Digestul NU circulă prin intent.
 */
public class ApprovalActionReceiver extends BroadcastReceiver {

    static final String ACTION_DECIDE = "io.github.danielsmk.hades.APPROVAL_DECIDE";
    static final String EXTRA_ID = "id";
    static final String EXTRA_DECISION = "decision";

    @Override
    public void onReceive(final Context context, Intent intent) {
        if (intent == null || !ACTION_DECIDE.equals(intent.getAction())) return;
        final String id = intent.getStringExtra(EXTRA_ID);
        final String decision = intent.getStringExtra(EXTRA_DECISION);
        if (id == null || id.isEmpty()
                || (!"approve".equals(decision) && !"reject".equals(decision))) return;

        final Context app = context.getApplicationContext();
        final PendingResult pending = goAsync();
        new Thread(new Runnable() {
            @Override
            public void run() {
                String msg;
                boolean ok = false;
                try {
                    String path = "/approvals/" + Uri.encode(id);
                    // 1. Digestul proaspăt, direct de la core.
                    JSONObject detail = Status.bodyOf(Status.get(app, path));
                    if (detail == null) {
                        msg = "Aprobarea nu mai există sau core-ul nu răspunde";
                    } else {
                        String digest = detail.optString("digest", "");
                        JSONObject body = new JSONObject();
                        body.put("digest", digest);
                        body.put("decision", decision);
                        String res = Status.post(app, path, body);
                        int code = codeOf(res);
                        ok = code >= 200 && code < 300;
                        if (ok) {
                            msg = "approve".equals(decision) ? "Aprobat" : "Refuzat";
                        } else {
                            msg = "Trimiterea deciziei a eșuat (" + code + ")";
                        }
                    }
                } catch (Exception e) {
                    msg = "Eroare: " + e.getMessage();
                }

                if (ok) {
                    // Decizia a plecat: scoatem notificarea și permitem re-notificarea dacă reapare.
                    ApprovalWatcherService.cancelApproval(app, id);
                    ApprovalWatcherService.forgetNotified(app, id);
                } else {
                    // Lăsăm notificarea, dar scoatem id-ul din set ca poll-ul următor să reîncerce.
                    ApprovalWatcherService.forgetNotified(app, id);
                }
                toast(app, msg);
                pending.finish();
            }
        }, "hades-approval-action").start();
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

    private static void toast(final Context app, final String msg) {
        new Handler(Looper.getMainLooper()).post(new Runnable() {
            @Override
            public void run() {
                try {
                    Toast.makeText(app, msg, Toast.LENGTH_SHORT).show();
                } catch (Exception ignored) {
                }
            }
        });
    }
}
