package io.github.danielsmk.hades;

import android.app.PendingIntent;
import android.appwidget.AppWidgetManager;
import android.appwidget.AppWidgetProvider;
import android.content.Context;
import android.content.Intent;
import android.widget.RemoteViews;

import org.json.JSONArray;
import org.json.JSONObject;

/** Widget 4x2: stare + misiune + aprobări, din cache, cu fetch la actualizarea permisă de sistem. */
public class HadesWidget extends AppWidgetProvider {

    @Override
    public void onUpdate(Context context, AppWidgetManager manager, int[] ids) {
        // Afișează întâi cache-ul, apoi încearcă un fetch proaspăt.
        for (int id : ids) updateOne(context, manager, id, Status.cached(context), false);
        final PendingResult pending = goAsync();
        new Thread(() -> {
            JSONObject fresh = Status.fetch(context);
            JSONObject show = fresh != null ? fresh : Status.cached(context);
            for (int id : ids) updateOne(context, manager, id, show, fresh != null);
            pending.finish();
        }).start();
    }

    private void updateOne(Context context, AppWidgetManager manager, int id,
                           JSONObject json, boolean fetchOk) {
        RemoteViews views = new RemoteViews(context.getPackageName(), R.layout.widget_hades);
        String badge = Status.badge(fetchOk, json);
        views.setTextViewText(R.id.widget_title, "HADES · " + badge);
        if (json == null) {
            views.setTextViewText(R.id.widget_state, "Fără status — verifică Tailscale");
            views.setTextViewText(R.id.widget_mission, "");
        } else {
            String state = json.optString("state", "Stare necunoscută");
            String loopState = json.optString("loop_state", "").trim();
            if (!loopState.isEmpty()) state = loopState.toUpperCase() + " · " + state;
            views.setTextViewText(R.id.widget_state, state);
            String mission = json.isNull("mission") ? "" : json.optString("mission", "");
            JSONArray approvals = json.optJSONArray("approvals");
            int n = approvals == null ? 0 : approvals.length();
            String second = mission.isEmpty() ? "Nicio misiune activă" : mission;
            if (n > 0) second += "  ·  " + n + " de aprobat";
            views.setTextViewText(R.id.widget_mission, second);
        }
        Intent open = new Intent(context, MainActivity.class);
        open.setFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_CLEAR_TOP);
        PendingIntent pi = PendingIntent.getActivity(context, id, open,
                PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE);
        views.setOnClickPendingIntent(R.id.widget_root, pi);
        manager.updateAppWidget(id, views);
    }
}
