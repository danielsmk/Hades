package io.github.danielsmk.hades;

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.Socket;
import java.net.URL;
import java.nio.charset.StandardCharsets;

/**
 * Dovadă de integrare felia 1: logica app-ului (OperationRecovery) contra
 * unui core real izolat (mock model, date temporare), 100 întreruperi
 * injectate, 25 per fază:
 *   A răspuns pierdut după acceptare (socket închis fără citire)
 *   B core jos la trimitere (connect refuzat) → 404 → retrimitere explicită
 *   C retry/dublu-tap aceeași cheie + același payload
 *   D anulare pe ID + replay anulare + decizie după anulare refuzată
 * Invariant: 0 misiuni duplicate per operation_id, stare identificabilă
 * per ID la final. Rulare manuală (nu în suitele deterministe):
 *   javac -d /tmp/or-it src/.../OperationRecovery.java test/OperationRecoveryIT.java
 *   java -cp /tmp/or-it io.github.danielsmk.hades.OperationRecoveryIT <baseUrl> <token>
 * Tokenul vine din pairing-ul core-ului izolat; nu se tipărește.
 */
public final class OperationRecoveryIT {
    private static String base;
    private static String token;
    private static int interruptions = 0, duplicates = 0, identifiable = 0;
    private static int passed = 0, failed = 0;

    private static void check(String name, boolean cond) {
        if (cond) passed++;
        else { failed++; System.out.println("  FAIL " + name); }
    }

    private static final class Resp {
        int code; String body = "";
    }

    private static Resp req(String method, String path, String json) {
        Resp r = new Resp();
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(base + path).openConnection();
            c.setConnectTimeout(5000);
            c.setReadTimeout(10000);
            c.setRequestMethod(method);
            c.setRequestProperty("X-Hades-Token", token);
            if (json != null) {
                c.setDoOutput(true);
                c.setRequestProperty("Content-Type", "application/json");
                c.getOutputStream().write(json.getBytes(StandardCharsets.UTF_8));
            }
            r.code = c.getResponseCode();
            InputStream in = r.code >= 400 ? c.getErrorStream()
                    : c.getInputStream();
            if (in != null) {
                StringBuilder sb = new StringBuilder();
                try (BufferedReader br = new BufferedReader(
                        new InputStreamReader(in, StandardCharsets.UTF_8))) {
                    String line;
                    while ((line = br.readLine()) != null) sb.append(line);
                }
                r.body = sb.toString();
            }
        } catch (Exception e) {
            r.code = 0;
            r.body = "";
        } finally {
            if (c != null) c.disconnect();
        }
        return r;
    }

    /** Extrage un câmp string simplu din JSON (fără org.json pe JVM). */
    private static String field(String json, String key) {
        // Core-ul răspunde JSON indentat: "cheie": "valoare".
        java.util.regex.Matcher m = java.util.regex.Pattern
                .compile("\"" + key + "\"\\s*:\\s*\"([^\"]*)\"")
                .matcher(json);
        return m.find() ? m.group(1) : null;
    }

    private static String missionJson(OperationRecovery.Record r) {
        return "{\"text\":\"" + r.text + "\",\"operation_id\":\""
                + r.operationId + "\"}";
    }

    private static OperationRecovery.Record newRec(String text) {
        long now = System.currentTimeMillis();
        return new OperationRecovery.Record(OperationRecovery.newOperationId(),
                text, "", OperationRecovery.SENDING, false, now, now);
    }

    /** Status pe ID, ca la reconectare; true dacă starea e identificabilă. */
    private static boolean statusCheck(OperationRecovery.Record r) {
        Resp s = req("GET", "/operations/" + r.operationId, null);
        OperationRecovery.applyStatusResult(r, s.code,
                field(s.body, "state"), System.currentTimeMillis());
        return s.code == 200 && field(s.body, "state") != null;
    }

    public static void main(String[] args) throws Exception {
        base = args[0];
        token = args[1];
        URL u = new URL(base);

        // A) Răspuns pierdut: POST pleacă, socketul se închide fără citire.
        for (int i = 0; i < 25; i++) {
            interruptions++;
            OperationRecovery.Record r = newRec("raport scurt felia1 A " + i);
            String payload = missionJson(r);
            try (Socket sock = new Socket(u.getHost(), u.getPort())) {
                OutputStream out = sock.getOutputStream();
                String http = "POST /mission HTTP/1.1\r\nHost: " + u.getHost()
                        + "\r\nX-Hades-Token: " + token
                        + "\r\nContent-Type: application/json\r\n"
                        + "Content-Length: "
                        + payload.getBytes(StandardCharsets.UTF_8).length
                        + "\r\nConnection: close\r\n\r\n" + payload;
                out.write(http.getBytes(StandardCharsets.UTF_8));
                out.flush();
                sock.shutdownOutput();
                Thread.sleep(250); // core-ul acceptă; răspunsul nu se citește
            }
            // App-ul: livrare incertă -> unknown, NU retrimitere automată.
            OperationRecovery.applySendResult(r, 0, null,
                    System.currentTimeMillis());
            check("A" + i + " unknown după răspuns pierdut",
                    OperationRecovery.UNKNOWN.equals(r.state));
            // Reconectare: status pe ID identifică misiunea deja acceptată.
            boolean idOk = statusCheck(r);
            if (idOk) identifiable++;
            check("A" + i + " stare identificabilă pe ID", idOk && r.confirmed);
            // Retry explicit aceeași cheie: aceeași misiune, replayed.
            Resp retry = req("POST", "/mission", payload);
            Resp retry2 = req("POST", "/mission", payload);
            String m1 = field(retry.body, "mission_id");
            String m2 = field(retry2.body, "mission_id");
            if (m1 == null || !m1.equals(m2)) duplicates++;
            check("A" + i + " retry = aceeași misiune",
                    retry.code == 202 && m1 != null && m1.equals(m2)
                            && retry.body.contains("\"replayed\": true"));
        }

        // B) Core jos la trimitere -> unknown; status 404 -> not_found;
        //    retrimitere explicită același ID -> o singură misiune.
        for (int i = 0; i < 25; i++) {
            interruptions++;
            OperationRecovery.Record r = newRec("raport scurt felia1 B " + i);
            int deadCode;
            try (Socket ignored = new Socket(u.getHost(), 9)) {
                deadCode = 200;
            } catch (Exception e) {
                deadCode = 0; // connect refuzat: nimic nu a plecat
            }
            OperationRecovery.applySendResult(r, deadCode, null,
                    System.currentTimeMillis());
            check("B" + i + " unknown când core e jos",
                    OperationRecovery.UNKNOWN.equals(r.state));
            Resp s = req("GET", "/operations/" + r.operationId, null);
            OperationRecovery.applyStatusResult(r, s.code,
                    field(s.body, "state"), System.currentTimeMillis());
            check("B" + i + " 404 -> not_found (decizie explicită)",
                    s.code == 404
                            && OperationRecovery.NOT_FOUND.equals(r.state));
            Resp send = req("POST", "/mission", missionJson(r));
            OperationRecovery.applySendResult(r, send.code,
                    field(send.body, "state"), System.currentTimeMillis());
            Resp again = req("POST", "/mission", missionJson(r));
            String m1 = field(send.body, "mission_id");
            String m2 = field(again.body, "mission_id");
            if (m1 == null || !m1.equals(m2)) duplicates++;
            check("B" + i + " retrimitere explicită = 1 misiune",
                    send.code == 202 && r.confirmed
                            && m1 != null && m1.equals(m2));
            if (statusCheck(r)) identifiable++;
        }

        // C) Dublu-tap / retry imediat aceeași cheie + payload.
        for (int i = 0; i < 25; i++) {
            interruptions++;
            OperationRecovery.Record r = newRec("raport scurt felia1 C " + i);
            Resp first = req("POST", "/mission", missionJson(r));
            Resp second = req("POST", "/mission", missionJson(r));
            String m1 = field(first.body, "mission_id");
            String m2 = field(second.body, "mission_id");
            if (m1 == null || !m1.equals(m2)) duplicates++;
            check("C" + i + " dublu-tap = aceeași misiune",
                    first.code == 202 && second.code == 202
                            && m1 != null && m1.equals(m2)
                            && second.body.contains("\"replayed\": true"));
            OperationRecovery.applySendResult(r, first.code,
                    field(first.body, "state"), System.currentTimeMillis());
            if (statusCheck(r)) identifiable++;
            // Aceeași cheie, alt payload = conflict 409, fără efect.
            Resp conflict = req("POST", "/mission",
                    "{\"text\":\"alt conținut " + i
                            + "\",\"operation_id\":\"" + r.operationId + "\"}");
            check("C" + i + " conflict alt payload 409", conflict.code == 409);
        }

        // D) Anulare pe ID (aprobare în așteptare) + replay + refuz decizie.
        for (int i = 0; i < 25; i++) {
            interruptions++;
            OperationRecovery.Record r = newRec("propunere felia1 D " + i);
            Resp propose = req("POST", "/memory/propose",
                    "{\"text\":\"fapt felia1 D " + i
                            + "\",\"type\":\"fact\",\"tier\":\"internal\","
                            + "\"source\":\"captură app Hades\","
                            + "\"operation_id\":\"" + r.operationId + "\"}");
            check("D" + i + " propunere acceptată", propose.code == 202);
            // Retry outbox (202 pierdut): aceeași propunere, fără duplicat.
            Resp proposeRetry = req("POST", "/memory/propose",
                    "{\"text\":\"fapt felia1 D " + i
                            + "\",\"type\":\"fact\",\"tier\":\"internal\","
                            + "\"source\":\"captură app Hades\","
                            + "\"operation_id\":\"" + r.operationId + "\"}");
            String a1 = field(propose.body, "id");
            // approval.id e al doilea "id" din răspuns; comparăm operation_id
            check("D" + i + " retry outbox același operation_id",
                    proposeRetry.code == 202
                            && r.operationId.equals(
                                    field(proposeRetry.body, "operation_id")));
            if (statusCheck(r)) identifiable++;
            check("D" + i + " awaiting_approval identificabil",
                    "awaiting_approval".equals(r.state)
                            && OperationRecovery.cancellable(r));
            Resp cancel = req("POST",
                    "/operations/" + r.operationId + "/cancel", "{}");
            boolean recheck = OperationRecovery.applyCancelResult(
                    r, cancel.code, System.currentTimeMillis());
            check("D" + i + " anulare pe ID reușită",
                    cancel.code == 200 && !recheck
                            && "cancelled".equals(r.state));
            Resp cancelAgain = req("POST",
                    "/operations/" + r.operationId + "/cancel", "{}");
            check("D" + i + " replay anulare idempotent",
                    cancelAgain.code == 200
                            && cancelAgain.body.contains("\"replayed\": true"));
            Resp st = req("GET", "/operations/" + r.operationId, null);
            check("D" + i + " status terminal cancelled pe ID",
                    st.code == 200
                            && "cancelled".equals(field(st.body, "state")));
            if (a1 == null) duplicates++; // propunerea trebuie să existe o dată
        }

        System.out.println("OperationRecoveryIT: " + passed + "/"
                + (passed + failed) + " · întreruperi " + interruptions
                + " · duplicate " + duplicates
                + " · identificabile " + identifiable + "/" + interruptions);
        if (failed > 0 || duplicates > 0) System.exit(1);
    }
}
