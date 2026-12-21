package io.github.danielsmk.hades;

import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.net.Uri;
import android.os.Bundle;

/**
 * Ținta de Share (2026-12-21): primește ACTION_SEND text/plain din
 * orice app și pune conținutul în coada locală „pending_shares",
 * de unde MainActivity/core îl preiau la integrare (deduplicarea și
 * curățarea URL-ului sunt în core share-intake.ts, nu aici).
 * Fără rețea, fără UI propriu: salvează și închide. Sursa = referrer
 * (pachetul care a trimis), spus cinstit „necunoscută" dacă lipsește.
 * Limite: doar text/plain; imagini/fișiere = felie separată.
 */
public final class ShareActivity extends Activity {

    static final String PREFS = "pending_shares";
    static final String KEY_QUEUE = "queue";
    static final String SEP = "\u0001";
    static final String REC = "\u0002";

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        Intent intent = getIntent();
        if (intent != null && Intent.ACTION_SEND.equals(intent.getAction())
                && "text/plain".equals(intent.getType())) {
            String text = intent.getStringExtra(Intent.EXTRA_TEXT);
            String title = intent.getStringExtra(Intent.EXTRA_SUBJECT);
            Uri referrer = getReferrer();
            String source = referrer != null && referrer.getHost() != null
                    ? referrer.getHost() : "";
            enqueue(source, title == null ? "" : title, text == null ? "" : text);
        }
        finish();
    }

    private void enqueue(String source, String title, String text) {
        if (text.trim().isEmpty() && title.trim().isEmpty()) {
            return;
        }
        SharedPreferences prefs = getSharedPreferences(PREFS, MODE_PRIVATE);
        String existing = prefs.getString(KEY_QUEUE, "");
        String record = source + SEP + title + SEP + text + SEP
                + System.currentTimeMillis();
        prefs.edit()
                .putString(KEY_QUEUE, existing.isEmpty() ? record : existing + REC + record)
                .apply();
    }
}
