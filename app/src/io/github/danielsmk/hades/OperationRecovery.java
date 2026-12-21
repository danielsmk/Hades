package io.github.danielsmk.hades;

import java.util.ArrayList;
import java.util.List;
import java.util.UUID;

/**
 * Recuperare idempotentă cap-coadă, partea de app (felia 1, 2026-12-20).
 *
 * Goal: o misiune trimisă din app nu se dublează niciodată la deconectare,
 * răspuns pierdut sau repornire app/core. Metrică: 0 duplicate la
 * întreruperi injectate, stare identificabilă per ID după reconectare.
 *
 * Contract core (meow-core v0.16, src/operations.ts + server.ts):
 * - POST /mission acceptă `operation_id` (8–128, [A-Za-z0-9._-]); aceeași
 *   cheie + același payload = aceeași misiune, fără efect nou; aceeași
 *   cheie + alt payload = 409 conflict, fără efect.
 * - GET /operations/{id} = starea curentă; 404 NOT_FOUND = „unknown",
 *   NU „sigur neexecutat" — deci app-ul nu retrimite automat la 404,
 *   ci cere decizia explicită a lui Lord („Trimite din nou", același ID).
 * - POST /operations/{id}/cancel anulează ce încă se poate anula;
 *   409 = deja pornit/terminal, starea se recitește, nu se pretinde anulat.
 *
 * Reguli app:
 * - ID-ul se generează și se persistă ÎNAINTE de POST (stare `sending`);
 *   dacă app-ul moare în timpul trimiterii, la pornire `sending` devine
 *   `unknown` și se întreabă statusul, nu se retrimite orb.
 * - Răspuns pierdut / rețea căzută = `unknown`: la reconectare se întreabă
 *   GET /operations/{id}; nu se retrimite misiunea.
 * - Retry manual cu același text neconfirmat refolosește același ID.
 * Pur JVM, fără Android: testabil determinist (OperationRecoveryTest).
 */
public final class OperationRecovery {

    private OperationRecovery() {}

    /** Stări locale, peste cele ale core-ului. */
    public static final String SENDING = "sending";
    public static final String UNKNOWN = "unknown";
    public static final String NOT_FOUND = "not_found";
    public static final String CONFLICT = "conflict";

    /** Plafon registru local; terminalele vechi se evacuează primele. */
    static final int MAX_RECORDS = 20;

    public static final class Record {
        public String operationId;
        public String text;
        public String conversationId;
        public String state;
        /** True după ce core-ul a confirmat acceptarea (202 sau status 200). */
        public boolean confirmed;
        public long createdAtMs;
        public long updatedAtMs;

        public Record(String operationId, String text, String conversationId,
                      String state, boolean confirmed,
                      long createdAtMs, long updatedAtMs) {
            this.operationId = operationId;
            this.text = text == null ? "" : text;
            this.conversationId = conversationId == null ? "" : conversationId;
            this.state = state == null ? UNKNOWN : state;
            this.confirmed = confirmed;
            this.createdAtMs = createdAtMs;
            this.updatedAtMs = updatedAtMs;
        }
    }

    /** UUID complet: trece regex-ul core-ului [A-Za-z0-9][A-Za-z0-9._-]{7,127}. */
    public static String newOperationId() {
        return UUID.randomUUID().toString();
    }

    public static boolean isValidId(String id) {
        return id != null && id.matches("[A-Za-z0-9][A-Za-z0-9._-]{7,127}");
    }

    /** Stări terminale ale core-ului + conflictul local. */
    public static boolean isTerminal(String state) {
        if (state == null) return false;
        switch (state) {
            case "done": case "error": case "rejected": case "timeout":
            case "cancelled": case "uncertain": case CONFLICT:
                return true;
            default:
                return false;
        }
    }

    /**
     * La reconectare întrebăm statusul pentru tot ce nu e terminal și nu
     * așteaptă decizia explicită a lui Lord (not_found).
     */
    public static boolean needsStatusCheck(Record r) {
        return r != null && !isTerminal(r.state) && !NOT_FOUND.equals(r.state);
    }

    /**
     * Anularea se oferă doar unde core-ul o poate onora: în coadă, în
     * așteptarea aprobării sau livrare incertă (unknown — core-ul poate
     * avea misiunea în coadă; dacă nu o cunoaște, răspunde 404 cinstit).
     * Ce rulează deja nu se pretinde anulabil.
     */
    public static boolean cancellable(Record r) {
        if (r == null) return false;
        switch (r.state) {
            case "queued": case "awaiting_approval": case UNKNOWN:
                return true;
            default:
                return false;
        }
    }

    /** Text uman scurt, RO, fără termeni tehnici bruți în suprafața principală. */
    public static String humanState(String state) {
        if (state == null) return "Stare necunoscută";
        switch (state) {
            case SENDING: return "Se trimite…";
            case UNKNOWN: return "Nu știu dacă a ajuns — verific la reconectare";
            case NOT_FOUND: return "Nu a ajuns la Hades — poți trimite din nou";
            case CONFLICT: return "Refuzat: același cod cu alt conținut";
            case "queued": return "În coadă";
            case "running": return "Lucrează acum";
            case "awaiting_approval": return "Așteaptă aprobarea ta";
            case "approved_pending_exec": return "Aprobat, pornește";
            case "executing": return "Se execută";
            case "pending_device": return "Așteaptă telefonul";
            case "delivered_uncertain":
                return "Livrat fără confirmare — nu retrimitem";
            case "done": return "Gata";
            case "error": return "A eșuat";
            case "rejected": return "Refuzat";
            case "timeout": return "A expirat fără răspuns";
            case "cancelled": return "Anulat";
            case "uncertain": return "Rezultat incert — nu se reia automat";
            default: return "Stare necunoscută";
        }
    }

    /**
     * Retry manual cu același text + conversație, încă neconfirmat:
     * refolosim ID-ul existent (core-ul deduplică), nu generăm unul nou
     * care ar crea o misiune dublă. O misiune confirmată nu se refolosește:
     * același text trimis din nou intenționat e o misiune nouă.
     */
    public static Record findReusable(List<Record> records, String text,
                                      String conversationId) {
        if (records == null || text == null) return null;
        String conv = conversationId == null ? "" : conversationId;
        for (Record r : records) {
            if (r.confirmed || isTerminal(r.state)) continue;
            if (text.equals(r.text) && conv.equals(r.conversationId)) return r;
        }
        return null;
    }

    /**
     * Rezultatul POST /mission. httpCode 0 = eroare de rețea / răspuns
     * pierdut (livrare incertă → unknown, niciodată retrimis automat).
     * replayedState = starea din răspuns la retry idempotent, dacă există.
     */
    public static void applySendResult(Record r, int httpCode,
                                       String replayedState, long nowMs) {
        r.updatedAtMs = nowMs;
        if (httpCode == 200 || httpCode == 202) {
            r.confirmed = true;
            r.state = (replayedState != null && !replayedState.isEmpty())
                    ? replayedState : "queued";
        } else if (httpCode == 409) {
            r.state = CONFLICT;
        } else if (httpCode == 400 || httpCode == 401 || httpCode == 403) {
            // Refuzat înainte de orice efect: sigur neacceptat, retrimis
            // doar explicit, după remediere (ex. pairing refăcut).
            r.confirmed = false;
            r.state = NOT_FOUND;
        } else {
            // 0 (rețea/timeout) sau 5xx: poate să fi ajuns. Unknown.
            r.state = UNKNOWN;
        }
    }

    /**
     * Rezultatul GET /operations/{id} la reconectare. 404 pe o operație
     * confirmată anterior = registru evacuat/stare pierdută → `uncertain`
     * (terminal, fără reluare automată), nu „trimite din nou".
     * Eroare de rețea/401/5xx: starea rămâne, se reîncearcă la următoarea
     * reconectare.
     */
    public static void applyStatusResult(Record r, int httpCode,
                                         String coreState, long nowMs) {
        if (httpCode == 200 && coreState != null && !coreState.isEmpty()) {
            r.confirmed = true;
            r.state = coreState;
            r.updatedAtMs = nowMs;
        } else if (httpCode == 404) {
            r.state = r.confirmed ? "uncertain" : NOT_FOUND;
            r.updatedAtMs = nowMs;
        }
    }

    /**
     * Rezultatul POST /operations/{id}/cancel. 409 = nu mai e anulabil
     * (a pornit sau e terminal): starea NU se schimbă local, apelantul
     * recitește statusul. Întoarce true dacă trebuie recitit statusul.
     */
    public static boolean applyCancelResult(Record r, int httpCode, long nowMs) {
        if (httpCode == 200) {
            r.confirmed = true;
            r.state = "cancelled";
            r.updatedAtMs = nowMs;
            return false;
        }
        if (httpCode == 404) {
            r.state = r.confirmed ? "uncertain" : NOT_FOUND;
            r.updatedAtMs = nowMs;
            return false;
        }
        return httpCode == 409;
    }

    /**
     * Normalizare la încărcare (pornire app): un `sending` rămas dintr-un
     * proces mort e livrare incertă → `unknown`, de verificat pe ID.
     */
    public static void normalizeOnLoad(List<Record> records) {
        if (records == null) return;
        for (Record r : records) {
            if (SENDING.equals(r.state)) r.state = UNKNOWN;
        }
    }

    /** Evacuare plafonată: doar terminale, cele mai vechi primele. */
    public static List<Record> prune(List<Record> records) {
        List<Record> out = new ArrayList<>(records);
        while (out.size() > MAX_RECORDS) {
            int victim = -1;
            long oldest = Long.MAX_VALUE;
            for (int i = 0; i < out.size(); i++) {
                Record r = out.get(i);
                if (isTerminal(r.state) && r.updatedAtMs < oldest) {
                    oldest = r.updatedAtMs;
                    victim = i;
                }
            }
            if (victim < 0) break; // neterminalele nu se evacuează niciodată
            out.remove(victim);
        }
        return out;
    }

    // ---------- serializare compactă pentru SharedPreferences ----------
    // O linie per înregistrare, câmpuri separate prin tab, cu escape
    // pentru \ \t \n \r în text. Fără org.json: pur JVM, testabil.

    public static String serialize(List<Record> records) {
        StringBuilder sb = new StringBuilder();
        for (Record r : records) {
            if (sb.length() > 0) sb.append('\n');
            sb.append(escape(r.operationId)).append('\t')
              .append(escape(r.state)).append('\t')
              .append(r.confirmed ? '1' : '0').append('\t')
              .append(r.createdAtMs).append('\t')
              .append(r.updatedAtMs).append('\t')
              .append(escape(r.conversationId)).append('\t')
              .append(escape(r.text));
        }
        return sb.toString();
    }

    /** Liniile corupte se sar; niciodată excepție la pornire. */
    public static List<Record> deserialize(String s) {
        List<Record> out = new ArrayList<>();
        if (s == null || s.isEmpty()) return out;
        for (String line : s.split("\n", -1)) {
            if (line.isEmpty()) continue;
            String[] f = line.split("\t", -1);
            if (f.length != 7) continue;
            String id = unescape(f[0]);
            if (!isValidId(id)) continue;
            try {
                out.add(new Record(id, unescape(f[6]), unescape(f[5]),
                        unescape(f[1]), "1".equals(f[2]),
                        Long.parseLong(f[3]), Long.parseLong(f[4])));
            } catch (NumberFormatException ignored) {
                // linie coruptă: sărită, restul registrului rămâne valid
            }
        }
        return out;
    }

    private static String escape(String s) {
        if (s == null) return "";
        return s.replace("\\", "\\\\").replace("\t", "\\t")
                .replace("\n", "\\n").replace("\r", "\\r");
    }

    private static String unescape(String s) {
        StringBuilder sb = new StringBuilder();
        for (int i = 0; i < s.length(); i++) {
            char c = s.charAt(i);
            if (c == '\\' && i + 1 < s.length()) {
                char n = s.charAt(++i);
                switch (n) {
                    case 't': sb.append('\t'); break;
                    case 'n': sb.append('\n'); break;
                    case 'r': sb.append('\r'); break;
                    default: sb.append(n); break;
                }
            } else {
                sb.append(c);
            }
        }
        return sb.toString();
    }
}
