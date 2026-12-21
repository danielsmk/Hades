package io.github.danielsmk.hades;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Gate mâini + revalidare TOCTOU (verdict Gimi gap 4, B4): înainte de
 * execuție ecranul se recitește și se compară cu aprobarea legată prin
 * digest. Reguli stricte, toate fail-closed:
 *  - pachetul țintă e OBLIGATORIU în propunere și identic cu fereastra
 *    activă (gol = refuz, nu „sari verificarea”);
 *  - tap-ul cere UN SINGUR nod clicabil+activ+vizibil cu text/desc EXACT
 *    egal cu label-ul aprobat, iar coordonatele cad în bounds-ul lui
 *    (contains nu contează, neclickabil nu contează, 2+ noduri = ambiguu
 *    = refuz);
 *  - destinatarul și payload-ul, dacă sunt în aprobare, trebuie să apară
 *    EXACT (element întreg / câmp editabil întreg), nu ca subșir;
 *  - imediat înainte de gest fereastra se recitește (sameWindow): pachet
 *    sau window_id schimbat între validare și dispatch = anulare +
 *    invalidare, 0 gesturi;
 *  - ACK de succes doar după callback-ul gestului + stare post-acțiune
 *    verificată (verifyPostState: ecranul recitit diferă observabil de
 *    cel de dinaintea gestului). Dispatch acceptat ≠ efect.
 * Read-only implicit: validatorul nu atinge nimic, doar judecă.
 */
final class HandsGate {

    static final class Verdict {
        boolean ok;
        String detail = "";
        String currentRecipient = "";
        String currentPayload = "";
        String currentPackage = "";
        int exactClickableMatches = 0;
    }

    private HandsGate() {
    }

    private static String norm(String s) {
        return s == null ? "" : s.trim().replaceAll("\\s+", " ");
    }

    /** Pachet Android plauzibil: segmente separate prin punct, fără spații. */
    static boolean validPackage(String pkg) {
        return pkg != null && pkg.matches("[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+");
    }

    /**
     * Revalidează aprobarea (args) contra ecranului curent (screen).
     * Orice diferență sau lipsă = ok=false cu motiv; apelantul invalidează
     * și NU expediază niciun gest.
     */
    static Verdict revalidate(JSONObject args, JSONObject screen) {
        Verdict v = new Verdict();
        if (args == null || screen == null) {
            v.detail = "ecran necitiibil la execuție — invalidat, nu execut";
            return v;
        }
        v.currentPackage = norm(screen.optString("package_name", ""));
        String expectedPackage = norm(args.optString("package_name", ""));
        if (!validPackage(expectedPackage)) {
            v.detail = "package_name lipsește/invalid în aprobare — refuz (pachet obligatoriu)";
            return v;
        }
        if (!expectedPackage.equals(v.currentPackage)) {
            v.detail = "aplicația s-a schimbat: aprobat " + expectedPackage
                    + ", acum " + (v.currentPackage.isEmpty() ? "(necunoscută)" : v.currentPackage);
            return v;
        }

        JSONArray elements = screen.optJSONArray("elements");
        String label = norm(args.optString("label", ""));
        String recipient = norm(args.optString("recipient", ""));
        String payload = norm(args.optString("payload_text", ""));
        double x = args.optDouble("x", -1), y = args.optDouble("y", -1);
        boolean isTap = "tap".equals(args.optString("action", ""));

        boolean recipientExact = recipient.isEmpty();
        boolean payloadExact = payload.isEmpty();
        StringBuilder editable = new StringBuilder();
        int exactClickable = 0;
        boolean uniqueNodeContainsPoint = false;

        if (elements != null) {
            for (int i = 0; i < elements.length(); i++) {
                JSONObject e = elements.optJSONObject(i);
                if (e == null || e.optBoolean("password", false)) continue;
                String text = norm(e.optString("text", ""));
                String desc = norm(e.optString("desc", ""));
                if (!recipient.isEmpty()
                        && (text.equals(recipient) || desc.equals(recipient))) {
                    recipientExact = true;
                }
                if (e.optBoolean("editable", false) && !text.isEmpty()) {
                    if (editable.length() > 0) editable.append('\n');
                    editable.append(text);
                    if (!payload.isEmpty() && text.equals(payload)) payloadExact = true;
                } else if (!payload.isEmpty()
                        && (text.equals(payload) || desc.equals(payload))) {
                    payloadExact = true;
                }
                if (isTap && !label.isEmpty()
                        && e.optBoolean("clickable", false)
                        && e.optBoolean("enabled", true)
                        && e.optBoolean("visible", true)
                        && (text.equals(label) || desc.equals(label))) {
                    exactClickable++;
                    JSONArray b = e.optJSONArray("bounds");
                    if (b != null && b.length() == 4 && x >= 0 && y >= 0
                            && x >= b.optInt(0) && x <= b.optInt(2)
                            && y >= b.optInt(1) && y <= b.optInt(3)) {
                        uniqueNodeContainsPoint = true;
                    }
                }
            }
        }
        v.exactClickableMatches = exactClickable;
        v.currentPayload = editable.toString();
        v.currentRecipient = recipientExact ? recipient : "";

        if (!recipientExact) {
            v.detail = "destinatarul aprobat („" + recipient + "”) nu mai e exact pe ecran";
            return v;
        }
        if (!payloadExact) {
            v.detail = "textul aprobat nu mai e exact pe ecran (payload schimbat)";
            return v;
        }
        if (!payload.isEmpty()) v.currentPayload = payload;
        if (isTap) {
            if (label.isEmpty()) {
                v.detail = "tap fără label aprobat — refuz (nodul țintă trebuie numit exact)";
                return v;
            }
            if (exactClickable == 0) {
                v.detail = "niciun nod clicabil cu potrivire exactă „" + label
                        + "” (contains/neclickabil nu contează)";
                return v;
            }
            if (exactClickable > 1) {
                v.detail = "ambiguu: " + exactClickable + " noduri clicabile „" + label
                        + "” — refuz, aprobare nouă pe țintă unică";
                return v;
            }
            if (!uniqueNodeContainsPoint) {
                v.detail = "nodul unic „" + label + "” nu mai e la coordonatele aprobate";
                return v;
            }
        }
        v.ok = true;
        v.detail = "revalidat: pachet, destinatar, text exact și nod clicabil unic identice cu aprobarea";
        return v;
    }

    /**
     * Aceeași fereastră ca la validare? Compară pachetul + window_id-ul
     * (dacă ambele ecrane îl poartă). Folosit pe ecranul recitit imediat
     * înainte de dispatch: schimbare = anulare + invalidare, 0 gesturi.
     */
    static boolean sameWindow(JSONObject validatedScreen, JSONObject freshScreen) {
        if (validatedScreen == null || freshScreen == null) return false;
        String pkgA = norm(validatedScreen.optString("package_name", ""));
        String pkgB = norm(freshScreen.optString("package_name", ""));
        if (pkgA.isEmpty() || !pkgA.equals(pkgB)) return false;
        if (validatedScreen.has("window_id") && freshScreen.has("window_id")) {
            return validatedScreen.optInt("window_id", -1)
                    == freshScreen.optInt("window_id", -2);
        }
        return true;
    }

    /**
     * Stare post-acțiune: ecranul recitit după callback-ul gestului trebuie
     * să fie citiibil, cu pachet valid, și să difere observabil de ecranul
     * de dinaintea gestului (semnătura elementelor). Ecran identic =
     * efect neverificat = NU e succes (ack ok=false, fără retry).
     */
    static Verdict verifyPostState(JSONObject args, JSONObject beforeScreen,
                                   JSONObject afterScreen) {
        Verdict v = new Verdict();
        if (afterScreen == null) {
            v.detail = "post-acțiune: ecran necitiibil — efect neverificat";
            return v;
        }
        v.currentPackage = norm(afterScreen.optString("package_name", ""));
        if (!validPackage(v.currentPackage)) {
            v.detail = "post-acțiune: pachet necunoscut — efect neverificat";
            return v;
        }
        if (signature(beforeScreen).equals(signature(afterScreen))) {
            v.detail = "post-acțiune: ecran identic cu cel de dinaintea gestului"
                    + " — efect neverificat (dispatch ≠ efect)";
            return v;
        }
        v.ok = true;
        v.detail = "post-acțiune verificată: ecranul s-a schimbat observabil în "
                + v.currentPackage;
        return v;
    }

    /**
     * open_app: revalidare fără gest — pachetul aprobat trebuie să fie
     * valid, payload-ul exact egal cu pachetul, destinatarul (numele app)
     * prezent. Execuția (launch intent) o face watcher-ul doar după asta;
     * starea post-acțiune = pachetul țintă în prim-plan.
     */
    static Verdict validateOpenApp(JSONObject args) {
        Verdict v = new Verdict();
        if (args == null) { v.detail = "open_app fără args — refuz"; return v; }
        String pkg = norm(args.optString("package_name", ""));
        String payload = norm(args.optString("payload_text", ""));
        String recipient = norm(args.optString("recipient", ""));
        v.currentPackage = pkg;
        if (!validPackage(pkg)) { v.detail = "open_app: pachet invalid/lipsă — refuz"; return v; }
        if (!pkg.equals(payload)) { v.detail = "open_app: payload ≠ pachet aprobat — refuz"; return v; }
        if (recipient.isEmpty()) { v.detail = "open_app: destinatar lipsă — refuz"; return v; }
        v.ok = true;
        v.detail = "open_app revalidat: " + recipient + " (" + pkg + ")";
        return v;
    }

    /** Semnătură deterministă a ecranului: pachet + elemente vizibile. */
    static String signature(JSONObject screen) {
        if (screen == null) return "";
        StringBuilder sb = new StringBuilder();
        sb.append(norm(screen.optString("package_name", ""))).append('|');
        JSONArray elements = screen.optJSONArray("elements");
        if (elements != null) {
            for (int i = 0; i < elements.length(); i++) {
                JSONObject e = elements.optJSONObject(i);
                if (e == null || e.optBoolean("password", false)) continue;
                sb.append(norm(e.optString("text", ""))).append('/')
                        .append(norm(e.optString("desc", ""))).append('/')
                        .append(e.optBoolean("clickable", false) ? 'c' : '-')
                        .append(e.optBoolean("checked", false) ? 'k' : '-')
                        .append(e.optBoolean("selected", false) ? 's' : '-')
                        .append(e.optBoolean("focused", false) ? 'f' : '-');
                JSONArray b = e.optJSONArray("bounds");
                if (b != null && b.length() == 4) {
                    sb.append('@').append(b.optInt(0)).append(',').append(b.optInt(1))
                            .append(',').append(b.optInt(2)).append(',').append(b.optInt(3));
                }
                sb.append(';');
            }
        }
        return sb.toString();
    }
}
