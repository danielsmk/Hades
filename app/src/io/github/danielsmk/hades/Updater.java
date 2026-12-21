package io.github.danielsmk.hades;

import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageInfo;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import android.os.Build;

import org.json.JSONObject;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.security.MessageDigest;
import java.util.Locale;

/**
 * Update din aplicație (v0.8), fără AndroidX / FileProvider.
 *
 * Contract core (tailnet, cu token X-Hades-Token):
 *   GET /update/manifest -> {version, versionCode, sha256, size, changelog,
 *                            published_at, url}
 *   GET /update/apk      -> APK-ul (autentificat)
 *
 * Reguli de siguranță, în ordinea asta:
 *  1. versionCode din manifest trebuie să fie STRICT mai mare decât cel
 *     instalat — downgrade-ul (<=) e refuzat înainte de orice descărcare.
 *  2. APK-ul se descarcă doar din aceeași origine cu core-ul (tokenul nu
 *     pleacă niciodată spre alt host), în cache-ul privat al app-ului.
 *  3. SHA-256 se verifică pe fișierul descărcat ÎNAINTE de instalare;
 *     hash greșit = fișier șters, eroare cinstită, nicio instalare.
 *  4. Pachetul din APK trebuie să fie al nostru și versionCode-ul din APK
 *     trebuie să coincidă cu manifestul (altfel ștergem și refuzăm).
 *  5. Instalarea pornește doar la apăsarea explicită „Instalează”, prin
 *     PackageInstaller session API (framework pur, fără permisiuni largi);
 *     Android arată oricum ecranul lui de confirmare.
 */
final class Updater {
    /** Plafon de bun-simț: APK-ul Hades are ~120KB; 200MB e deja absurd. */
    static final long MAX_APK_BYTES = 200L * 1024L * 1024L;

    private Updater() {}

    static final class Manifest {
        String version = "";
        long versionCode = -1;
        String sha256 = "";
        long size = 0;
        String changelog = "";
        String publishedAt = "";
        String url = "/update/apk";

        /** „v0.9” indiferent dacă core-ul trimite „0.9” sau „v0.9”. */
        String displayVersion() {
            String v = version == null ? "" : version.trim();
            if (v.startsWith("v") || v.startsWith("V")) v = v.substring(1);
            return "v" + (v.isEmpty() ? String.valueOf(versionCode) : v);
        }
    }

    static final class ManifestResult {
        Manifest manifest;   // null dacă error != null
        String error;        // mesaj cinstit, în română
    }

    interface Progress {
        void onProgress(long doneBytes, long totalBytes);
    }

    // ---------- versiune locală ----------

    static long localVersionCode(Context c) {
        try {
            PackageInfo info = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
            return versionCodeOf(info);
        } catch (Exception e) {
            return -1;
        }
    }

    static String localVersionName(Context c) {
        try {
            PackageInfo info = c.getPackageManager().getPackageInfo(c.getPackageName(), 0);
            return info.versionName == null ? "?" : info.versionName;
        } catch (Exception e) {
            return "?";
        }
    }

    @SuppressWarnings("deprecation")
    static long versionCodeOf(PackageInfo info) {
        if (info == null) return -1;
        return Build.VERSION.SDK_INT >= 28 ? info.getLongVersionCode() : info.versionCode;
    }

    // ---------- manifest ----------

    /** Blocant; cheamă doar de pe thread de fundal. */
    static ManifestResult fetchManifest(Context c) {
        ManifestResult r = new ManifestResult();
        if (!Status.paired(c)) {
            r.error = "conectează telefonul întâi (Mai mult → Conectare și adrese) — update-ul cere token";
            return r;
        }
        String result = Status.get(c, "/update/manifest");
        if (result == null || !result.startsWith("200")) {
            if (result != null && result.startsWith("401")) {
                r.error = "token invalid/revocat — refă pairing-ul";
            } else if (result != null && result.startsWith("404")) {
                r.error = "core-ul nu oferă încă update (404 pe /update/manifest)";
            } else {
                r.error = "core: " + result;
            }
            return r;
        }
        JSONObject body = Status.bodyOf(result);
        if (body == null) {
            r.error = "manifest invalid (nu e JSON)";
            return r;
        }
        Manifest m = new Manifest();
        m.version = body.optString("version", "").trim();
        m.versionCode = body.optLong("versionCode", -1);
        m.sha256 = body.optString("sha256", "").trim().toLowerCase(Locale.US);
        m.size = body.optLong("size", 0);
        m.changelog = body.optString("changelog", "").trim();
        m.publishedAt = body.optString("published_at", "").trim();
        String url = body.optString("url", "").trim();
        if (!url.isEmpty()) m.url = url;

        if (m.versionCode <= 0) {
            r.error = "manifest invalid: lipsește versionCode";
            return r;
        }
        if (!m.sha256.matches("[0-9a-f]{64}")) {
            r.error = "manifest invalid: sha256 lipsește sau nu e hex de 64 de caractere";
            return r;
        }
        if (m.size < 0 || m.size > MAX_APK_BYTES) {
            r.error = "manifest invalid: mărime absurdă (" + m.size + " bytes)";
            return r;
        }
        r.manifest = m;
        return r;
    }

    // ---------- descărcare + verificare ----------

    /**
     * URL-ul de descărcare, doar dacă rămâne pe originea core-ului.
     * Relativ („/update/apk”) = baza core-ului; absolut pe alt host = refuz
     * (tokenul nu pleacă spre altcineva). Null = refuzat.
     */
    static String resolveDownloadUrl(Context c, Manifest m) {
        try {
            URL base = new URL(Status.baseUrl(c));
            String raw = m.url == null ? "" : m.url.trim();
            if (raw.isEmpty()) raw = "/update/apk";
            URL target = new URL(base, raw);
            if (!sameOrigin(base, target)) return null;
            return target.toString();
        } catch (Exception e) {
            return null;
        }
    }

    private static boolean sameOrigin(URL a, URL b) {
        return a.getProtocol().equalsIgnoreCase(b.getProtocol())
                && a.getHost().equalsIgnoreCase(b.getHost())
                && effectivePort(a) == effectivePort(b);
    }

    private static int effectivePort(URL u) {
        return u.getPort() >= 0 ? u.getPort() : u.getDefaultPort();
    }

    /**
     * Descarcă APK-ul în cache-ul app-ului, cu progres, și îl verifică
     * (mărime + SHA-256 + pachet/versionCode din APK). Blocant, fundal.
     * La orice nepotrivire fișierul e șters și se aruncă Exception cu
     * motivul cinstit — nimic nu ajunge la instalare neverificat.
     */
    static File download(Context c, Manifest m, Progress progress) throws Exception {
        long local = localVersionCode(c);
        if (m.versionCode <= local) {
            throw new Exception("downgrade refuzat: core-ul oferă versionCode "
                    + m.versionCode + ", instalat e " + local);
        }
        String startUrl = resolveDownloadUrl(c, m);
        if (startUrl == null) {
            throw new Exception("URL de descărcare refuzat: nu e pe originea core-ului ("
                    + m.url + ") — tokenul nu pleacă spre alt host");
        }

        File dir = new File(c.getCacheDir(), "update");
        if (!dir.exists() && !dir.mkdirs()) {
            throw new Exception("nu pot crea folderul de cache pentru update");
        }
        File part = new File(dir, "hades-update.apk.part");
        File apk = new File(dir, "hades-update.apk");
        // Un APK vechi neverificat pentru manifestul curent nu rămâne în drum.
        if (apk.exists() && !apk.delete()) {
            throw new Exception("nu pot șterge APK-ul vechi din cache");
        }
        if (part.exists() && !part.delete()) {
            throw new Exception("nu pot șterge descărcarea veche din cache");
        }

        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        long total = 0;
        String url = startUrl;
        try {
            for (int hop = 0; hop <= 3; hop++) {
                HttpURLConnection conn = (HttpURLConnection) new URL(url).openConnection();
                conn.setConnectTimeout(5000);
                conn.setReadTimeout(30000);
                conn.setInstanceFollowRedirects(false);
                conn.setRequestProperty("Accept", "application/vnd.android.package-archive");
                // url e verificat same-origin la fiecare hop, deci tokenul e în siguranță.
                conn.setRequestProperty("X-Hades-Token", Status.token(c));
                int code = conn.getResponseCode();
                if (code >= 300 && code < 400) {
                    String location = conn.getHeaderField("Location");
                    conn.disconnect();
                    if (location == null || hop == 3) {
                        throw new Exception("descărcare eșuată: redirect fără destinație (" + code + ")");
                    }
                    URL next = new URL(new URL(url), location);
                    if (!sameOrigin(new URL(Status.baseUrl(c)), next)) {
                        throw new Exception("descărcare refuzată: redirect spre alt host");
                    }
                    url = next.toString();
                    continue;
                }
                if (code == 401) {
                    conn.disconnect();
                    throw new Exception("token invalid/revocat — refă pairing-ul");
                }
                if (code != 200) {
                    conn.disconnect();
                    throw new Exception("descărcare eșuată: core a răspuns " + code);
                }
                long expected = m.size > 0 ? m.size : conn.getContentLengthLong();
                try (InputStream in = conn.getInputStream();
                     OutputStream out = new FileOutputStream(part)) {
                    byte[] buf = new byte[16384];
                    int n;
                    while ((n = in.read(buf)) >= 0) {
                        if (n == 0) continue;
                        total += n;
                        if (total > MAX_APK_BYTES || (m.size > 0 && total > m.size)) {
                            throw new Exception("descărcare oprită: fișierul e mai mare decât "
                                    + "mărimea din manifest (" + formatSize(m.size) + ")");
                        }
                        digest.update(buf, 0, n);
                        out.write(buf, 0, n);
                        if (progress != null) progress.onProgress(total, expected);
                    }
                } finally {
                    conn.disconnect();
                }
                break;
            }
        } catch (Exception e) {
            part.delete();
            throw e;
        }

        if (m.size > 0 && total != m.size) {
            part.delete();
            throw new Exception("mărime greșită: am primit " + total + " bytes, manifestul spune "
                    + m.size + " — fișier șters, nimic instalat");
        }
        String actualHash = hex(digest.digest());
        if (!actualHash.equalsIgnoreCase(m.sha256)) {
            part.delete();
            throw new Exception("SHA-256 nu corespunde — fișier șters, nimic instalat. "
                    + "Așteptat " + shortHash(m.sha256) + ", primit " + shortHash(actualHash));
        }
        String archiveError = archiveError(c, part, m);
        if (archiveError != null) {
            part.delete();
            throw new Exception(archiveError + " — fișier șters, nimic instalat");
        }
        if (!part.renameTo(apk)) {
            part.delete();
            throw new Exception("nu pot muta APK-ul verificat în cache");
        }
        return apk;
    }

    /**
     * Verifică APK-ul de pe disc: pachetul nostru, versionCode = manifestul
     * și strict peste cel instalat. Null = OK, altfel motivul refuzului.
     */
    @SuppressWarnings("deprecation")
    static String archiveError(Context c, File apk, Manifest m) {
        PackageInfo info = c.getPackageManager()
                .getPackageArchiveInfo(apk.getAbsolutePath(), 0);
        if (info == null) return "fișierul descărcat nu e un APK valid";
        if (!c.getPackageName().equals(info.packageName)) {
            return "APK-ul e pentru alt pachet (" + info.packageName + "), nu pentru Hades";
        }
        long code = versionCodeOf(info);
        if (code != m.versionCode) {
            return "versionCode din APK (" + code + ") nu coincide cu manifestul ("
                    + m.versionCode + ")";
        }
        long local = localVersionCode(c);
        if (code <= local) {
            return "downgrade refuzat: APK versionCode " + code + " <= instalat " + local;
        }
        return null;
    }

    static String sha256Hex(File f) throws Exception {
        MessageDigest digest = MessageDigest.getInstance("SHA-256");
        try (InputStream in = new FileInputStream(f)) {
            byte[] buf = new byte[16384];
            int n;
            while ((n = in.read(buf)) >= 0) {
                if (n > 0) digest.update(buf, 0, n);
            }
        }
        return hex(digest.digest());
    }

    private static String hex(byte[] bytes) {
        StringBuilder sb = new StringBuilder(bytes.length * 2);
        for (byte b : bytes) sb.append(String.format(Locale.US, "%02x", b));
        return sb.toString();
    }

    static String shortHash(String hash) {
        if (hash == null || hash.length() <= 16) return String.valueOf(hash);
        return hash.substring(0, 8) + "…" + hash.substring(hash.length() - 8);
    }

    static String formatSize(long bytes) {
        if (bytes <= 0) return "mărime necunoscută";
        if (bytes < 1024) return bytes + " B";
        if (bytes < 1024L * 1024L) {
            return String.format(Locale.US, "%.0f KB", bytes / 1024.0);
        }
        return String.format(Locale.US, "%.1f MB", bytes / (1024.0 * 1024.0));
    }

    // ---------- instalare (PackageInstaller, fără AndroidX) ----------

    static boolean canInstall(Context c) {
        return c.getPackageManager().canRequestPackageInstalls();
    }

    /**
     * Pornește instalarea prin PackageInstaller session API. Se cheamă DOAR
     * după apăsarea explicită „Instalează”. Re-verifică hash-ul și APK-ul
     * chiar înainte de commit (fișierul din cache ar fi putut fi schimbat
     * între descărcare și apăsare). Blocant, fundal.
     * Android arată apoi ecranul lui de confirmare (STATUS_PENDING_USER_ACTION
     * ajunge în InstallResultReceiver).
     */
    static void install(Context c, Manifest m, File apk) throws Exception {
        if (!canInstall(c)) {
            throw new Exception("lipsește permisiunea „instalează aplicații necunoscute” "
                    + "pentru Hades — activeaz-o din setările Android");
        }
        if (apk == null || !apk.isFile()) {
            throw new Exception("APK-ul verificat nu mai e în cache — descarcă-l din nou");
        }
        String hash = sha256Hex(apk);
        if (!hash.equalsIgnoreCase(m.sha256)) {
            apk.delete();
            throw new Exception("SHA-256 nu mai corespunde la instalare — fișier șters, "
                    + "nimic instalat");
        }
        String archiveError = archiveError(c, apk, m);
        if (archiveError != null) {
            apk.delete();
            throw new Exception(archiveError + " — fișier șters, nimic instalat");
        }

        PackageManager pm = c.getPackageManager();
        PackageInstaller installer = pm.getPackageInstaller();
        PackageInstaller.SessionParams params = new PackageInstaller.SessionParams(
                PackageInstaller.SessionParams.MODE_FULL_INSTALL);
        params.setAppPackageName(c.getPackageName());
        params.setSize(apk.length());
        int sessionId = installer.createSession(params);
        PackageInstaller.Session session = null;
        try {
            session = installer.openSession(sessionId);
            try (InputStream in = new FileInputStream(apk);
                 OutputStream out = session.openWrite("hades-update.apk", 0, apk.length())) {
                byte[] buf = new byte[16384];
                int n;
                while ((n = in.read(buf)) >= 0) {
                    if (n > 0) out.write(buf, 0, n);
                }
                session.fsync(out);
            }
            Intent intent = new Intent(c, InstallResultReceiver.class)
                    .setAction(InstallResultReceiver.ACTION);
            int flags = PendingIntent.FLAG_UPDATE_CURRENT;
            if (Build.VERSION.SDK_INT >= 31) {
                // PackageInstaller completează extras (status + intent de
                // confirmare), deci PendingIntent-ul trebuie să fie mutable.
                flags |= PendingIntent.FLAG_MUTABLE;
            }
            PendingIntent pending = PendingIntent.getBroadcast(c, sessionId, intent, flags);
            session.commit(pending.getIntentSender());
        } catch (Exception e) {
            try {
                installer.abandonSession(sessionId);
            } catch (Exception ignored) {
            }
            throw e;
        } finally {
            if (session != null) session.close();
        }
    }
}
