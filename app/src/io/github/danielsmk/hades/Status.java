package io.github.danielsmk.hades;

import android.content.Context;
import android.content.SharedPreferences;

import org.json.JSONObject;

import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.text.SimpleDateFormat;
import java.util.Date;
import java.util.Locale;

/** Contractul de status: fetch, cache, parsare. Un singur loc, folosit de Activity și widget. */
final class Status {
    static final String PREFS = "hades";
    static final String DEFAULT_STATUS_URL = "http://100.64.0.1:8890/status.json";
    static final String DEFAULT_PC_URL = "http://100.64.0.1:8899/pc.html";
    static final long STALE_MS = 15L * 60L * 1000L;

    private Status() {}

    static SharedPreferences prefs(Context c) {
        return c.getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    static String statusUrl(Context c) {
        return prefs(c).getString("status_url", DEFAULT_STATUS_URL);
    }

    static String pcUrl(Context c) {
        return prefs(c).getString("pc_url", DEFAULT_PC_URL);
    }

    /** Fetch blocant; cheamă doar de pe thread de fundal. Null la orice eșec. */
    static JSONObject fetch(Context c) {
        HttpURLConnection conn = null;
        try {
            // v0.9 (fix Gimi 2): paired => status complet autentificat /status;
            // nepaired => /status.json public-safe (fără misiune/rezultat).
            boolean authed = paired(c);
            String url = authed ? baseUrl(c) + "/status" : statusUrl(c);
            conn = (HttpURLConnection) new URL(url).openConnection();
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(5000);
            conn.setRequestProperty("Accept", "application/json");
            if (authed) conn.setRequestProperty("X-Hades-Token", token(c));
            if (conn.getResponseCode() != 200) return null;
            StringBuilder sb = new StringBuilder();
            try (BufferedReader r = new BufferedReader(
                    new InputStreamReader(conn.getInputStream(), StandardCharsets.UTF_8))) {
                String line;
                while ((line = r.readLine()) != null) sb.append(line);
            }
            JSONObject json = new JSONObject(sb.toString());
            prefs(c).edit()
                    .putString("cache_status", json.toString())
                    .putLong("cache_at", System.currentTimeMillis())
                    .apply();
            return json;
        } catch (Exception e) {
            return null;
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    /** Baza core-ului, derivată din URL-ul de status (fără /status.json). */
    static String baseUrl(Context c) {
        String u = statusUrl(c).trim();
        if (u.endsWith("/status.json")) return u.substring(0, u.length() - "/status.json".length());
        int slash = u.lastIndexOf('/');
        return slash > "http://".length() ? u.substring(0, slash) : u;
    }

    // ---------- pairing / token (v0.3) ----------

    /** Tokenul primit la pairing; gol dacă telefonul nu e conectat. Nu se afișează niciodată. */
    static String token(Context c) {
        return prefs(c).getString("auth_token", "");
    }

    static String deviceId(Context c) {
        return prefs(c).getString("device_id", "");
    }

    static boolean paired(Context c) {
        return !token(c).isEmpty();
    }

    static void savePairing(Context c, String deviceId, String token) {
        prefs(c).edit()
                .putString("auth_token", token)
                .putString("device_id", deviceId)
                .apply();
    }

    static void clearPairing(Context c) {
        prefs(c).edit().remove("auth_token").remove("device_id").apply();
    }

    /**
     * Cerere JSON blocantă către core; cheamă doar de pe thread de fundal.
     * Headerul X-Hades-Token merge pe toate cererile în afară de POST /pair
     * (status.json e public-safe; statusul complet /status cere token local).
     * Întoarce "cod corp" sau "eroare: ...".
     */
    static String request(Context c, String method, String path, JSONObject body) {
        HttpURLConnection conn = null;
        try {
            conn = (HttpURLConnection) new URL(baseUrl(c) + path).openConnection();
            conn.setConnectTimeout(5000);
            conn.setReadTimeout(10000);
            conn.setRequestMethod(method);
            conn.setRequestProperty("Accept", "application/json");
            if (!"/pair".equals(path) && paired(c)) {
                conn.setRequestProperty("X-Hades-Token", token(c));
            }
            if (body != null) {
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json");
                byte[] bytes = body.toString().getBytes(StandardCharsets.UTF_8);
                conn.getOutputStream().write(bytes);
            }
            int code = conn.getResponseCode();
            java.io.InputStream in = code >= 400 ? conn.getErrorStream() : conn.getInputStream();
            StringBuilder sb = new StringBuilder();
            if (in != null) {
                try (BufferedReader r = new BufferedReader(
                        new InputStreamReader(in, StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = r.readLine()) != null) sb.append(line);
                }
            }
            return code + " " + sb;
        } catch (Exception e) {
            return "eroare: " + e.getMessage();
        } finally {
            if (conn != null) conn.disconnect();
        }
    }

    /** POST JSON cu token (exceptând /pair, care nu are încă token). */
    static String post(Context c, String path, JSONObject body) {
        return request(c, "POST", path, body);
    }

    /** GET JSON cu token, ex. detaliul unei aprobări. */
    static String get(Context c, String path) {
        return request(c, "GET", path, null);
    }

    /** Corpul JSON dintr-un rezultat "cod corp"; null dacă nu e JSON valid. */
    static JSONObject bodyOf(String result) {
        if (result == null) return null;
        int sp = result.indexOf(' ');
        if (sp < 0) return null;
        try {
            return new JSONObject(result.substring(sp + 1).trim());
        } catch (Exception e) {
            return null;
        }
    }

    static JSONObject cached(Context c) {
        String s = prefs(c).getString("cache_status", null);
        if (s == null) return null;
        try {
            return new JSONObject(s);
        } catch (Exception e) {
            return null;
        }
    }

    /** updated_at ISO 8601 → epoch ms; -1 dacă nu se poate parsa. */
    static long updatedAtMs(JSONObject json) {
        if (json == null) return -1;
        String s = json.optString("updated_at", "");
        if (s.isEmpty()) return -1;
        String[] patterns = {
                "yyyy-MM-dd'T'HH:mm:ssXXX",
                "yyyy-MM-dd'T'HH:mm:ss.SSSXXX",
                "yyyy-MM-dd'T'HH:mm:ss'Z'",
        };
        for (String p : patterns) {
            try {
                Date d = new SimpleDateFormat(p, Locale.US).parse(s);
                if (d != null) return d.getTime();
            } catch (Exception ignored) {
            }
        }
        return -1;
    }

    /** LIVE / STALE / OFFLINE, cinstit, din fetch + vârsta updated_at. */
    static String badge(boolean fetchOk, JSONObject json) {
        if (json == null) return "OFFLINE";
        long at = updatedAtMs(json);
        boolean fresh = at > 0 && System.currentTimeMillis() - at <= STALE_MS;
        if (fetchOk && fresh) return "LIVE";
        return "STALE";
    }

    static String agoText(long atMs) {
        if (atMs <= 0) return "actualizat: necunoscut";
        long sec = Math.max(0, (System.currentTimeMillis() - atMs) / 1000);
        if (sec < 60) return "actualizat acum " + sec + "s";
        long min = sec / 60;
        if (min < 60) return "actualizat acum " + min + " min";
        long h = min / 60;
        if (h < 24) return "actualizat acum " + h + " h";
        return "actualizat acum " + (h / 24) + " zile";
    }
}
