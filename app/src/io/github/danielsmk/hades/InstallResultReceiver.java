package io.github.danielsmk.hades;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInstaller;
import android.os.Build;
import android.widget.Toast;

/**
 * Rezultatul instalării pornite din Updater.install() (PackageInstaller).
 * Receiver-ul nu e exportat: îl cheamă doar PendingIntent-ul creat de app,
 * prin care PackageInstaller raportează statusul.
 *
 * STATUS_PENDING_USER_ACTION = Android cere confirmarea lui Lord în ecranul
 * lui de instalare; intentul de confirmare vine în EXTRA_INTENT și îl
 * deschidem imediat (app-ul e în prim-plan, tocmai a apăsat „Instalează”).
 * Restul statusurilor se spun cinstit: toast + text salvat pentru cardul de
 * update din Mai mult (MainActivity îl citește la onResume).
 */
public class InstallResultReceiver extends BroadcastReceiver {
    static final String ACTION = "io.github.danielsmk.hades.INSTALL_RESULT";

    @Override
    public void onReceive(Context context, Intent intent) {
        int status = intent.getIntExtra(PackageInstaller.EXTRA_STATUS,
                PackageInstaller.STATUS_FAILURE);
        String message = intent.getStringExtra(PackageInstaller.EXTRA_STATUS_MESSAGE);

        if (status == PackageInstaller.STATUS_PENDING_USER_ACTION) {
            Intent confirm = confirmIntent(intent);
            if (confirm != null) {
                confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
                try {
                    context.startActivity(confirm);
                    save(context, "Confirmă instalarea în ecranul Android.");
                    return;
                } catch (Exception e) {
                    save(context, "Nu pot deschide ecranul de confirmare Android: "
                            + e.getMessage());
                    toast(context, "Nu pot deschide confirmarea de instalare");
                    return;
                }
            }
            save(context, "Android cere confirmare, dar intentul lipsește — "
                    + "încearcă din nou din Mai mult → Actualizare.");
            return;
        }

        if (status == PackageInstaller.STATUS_SUCCESS) {
            save(context, "Update instalat ✓ Redeschide Hades ca să rulezi versiunea nouă.");
            toast(context, "Update instalat ✓");
            return;
        }

        String detail = statusText(status);
        if (message != null && !message.trim().isEmpty()) detail += " — " + message.trim();
        save(context, "Instalare eșuată: " + detail);
        toast(context, "Instalare eșuată: " + detail);
    }

    @SuppressWarnings("deprecation")
    private Intent confirmIntent(Intent intent) {
        if (Build.VERSION.SDK_INT >= 33) {
            return intent.getParcelableExtra(Intent.EXTRA_INTENT, Intent.class);
        }
        return intent.getParcelableExtra(Intent.EXTRA_INTENT);
    }

    private String statusText(int status) {
        switch (status) {
            case PackageInstaller.STATUS_FAILURE_ABORTED:
                return "anulată de tine";
            case PackageInstaller.STATUS_FAILURE_BLOCKED:
                return "blocată de sistem";
            case PackageInstaller.STATUS_FAILURE_CONFLICT:
                return "conflict cu versiunea instalată (semnătură/pachet)";
            case PackageInstaller.STATUS_FAILURE_INCOMPATIBLE:
                return "incompatibilă cu telefonul";
            case PackageInstaller.STATUS_FAILURE_INVALID:
                return "APK invalid";
            case PackageInstaller.STATUS_FAILURE_STORAGE:
                return "spațiu insuficient";
            default:
                return "status " + status;
        }
    }

    private void save(Context context, String text) {
        Status.prefs(context).edit()
                .putString("update_install_status", text)
                .putLong("update_install_status_at", System.currentTimeMillis())
                .apply();
    }

    private void toast(Context context, String text) {
        Toast.makeText(context, text, Toast.LENGTH_LONG).show();
    }
}
