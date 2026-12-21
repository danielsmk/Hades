package io.github.danielsmk.hades;

import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Teste JVM pentru HandsGate (B4, Gimi gap 4). Rulează pe PC cu org.json
 * real (nu stub-ul din android.jar):
 *   javac -cp json.jar -d /tmp/hg-test \
 *     src/io/github/danielsmk/hades/HandsGate.java test/HandsGateTest.java
 *   java -cp /tmp/hg-test:json.jar io.github.danielsmk.hades.HandsGateTest
 * Dovadă cu numere: 100 payloaduri schimbate + 100 schimbări app/fereastră
 * => toate refuzate de gate, 0 gesturi ar fi expediate pe aprobare veche.
 */
public final class HandsGateTest {

    private static int passed = 0, failed = 0;

    private static void check(String name, boolean cond) {
        if (cond) { passed++; System.out.println("  ok " + name); }
        else { failed++; System.out.println("  FAIL " + name); }
    }

    private static JSONObject el(String text, String desc, boolean clickable,
                                 boolean editable, int l, int t, int r, int b)
            throws Exception {
        JSONObject e = new JSONObject();
        e.put("text", text);
        e.put("desc", desc);
        e.put("clickable", clickable);
        e.put("enabled", true);
        e.put("visible", true);
        e.put("checked", false);
        e.put("selected", false);
        e.put("focused", false);
        e.put("editable", editable);
        e.put("password", false);
        JSONArray bounds = new JSONArray();
        bounds.put(l); bounds.put(t); bounds.put(r); bounds.put(b);
        e.put("bounds", bounds);
        return e;
    }

    private static JSONObject screen(String pkg, int windowId, JSONObject... elements)
            throws Exception {
        JSONObject s = new JSONObject();
        s.put("package_name", pkg);
        s.put("window_id", windowId);
        JSONArray arr = new JSONArray();
        for (JSONObject e : elements) arr.put(e);
        s.put("elements", arr);
        return s;
    }

    private static JSONObject args(String pkg, String label) throws Exception {
        JSONObject a = new JSONObject();
        a.put("action", "tap");
        a.put("x", 900); a.put("y", 2000);
        a.put("label", label);
        a.put("recipient", "Maria");
        a.put("payload_text", "Salut, ajung la 18:00");
        if (pkg != null) a.put("package_name", pkg);
        return a;
    }

    /** Ecranul „bun”: destinatar exact, payload exact editabil, Send unic. */
    private static JSONObject goodScreen() throws Exception {
        return screen("com.whatsapp", 7,
                el("Maria", "", false, false, 0, 0, 500, 100),
                el("Salut, ajung la 18:00", "", true, true, 0, 1800, 800, 1950),
                el("Send", "Send", true, false, 800, 1900, 1000, 2100));
    }

    public static void main(String[] argv) throws Exception {
        JSONObject good = goodScreen();
        JSONObject a = args("com.whatsapp", "Send");

        check("valid: pachet+destinatar+payload exact+nod unic => ok",
                HandsGate.revalidate(a, good).ok);
        check("pachet lipsă în aprobare => refuz",
                !HandsGate.revalidate(args(null, "Send"), good).ok);
        check("pachet gol în aprobare => refuz",
                !HandsGate.revalidate(args("", "Send"), good).ok);
        check("pachet invalid în aprobare => refuz",
                !HandsGate.revalidate(args("nu e pachet", "Send"), good).ok);
        check("altă aplicație pe ecran => refuz",
                !HandsGate.revalidate(a, screen("org.telegram.messenger", 7,
                        el("Maria", "", false, false, 0, 0, 500, 100),
                        el("Salut, ajung la 18:00", "", true, true, 0, 1800, 800, 1950),
                        el("Send", "", true, false, 800, 1900, 1000, 2100))).ok);
        check("pachet ecran gol (fereastră pierdută) => refuz",
                !HandsGate.revalidate(a, screen("", -1,
                        el("Send", "", true, false, 800, 1900, 1000, 2100))).ok);
        check("ecran null => refuz", !HandsGate.revalidate(a, null).ok);
        check("args null => refuz", !HandsGate.revalidate(null, good).ok);

        // Nodul țintă: exact, clicabil, unic, la coordonate.
        check("contains-only („Send now”) => refuz",
                !HandsGate.revalidate(a, screen("com.whatsapp", 7,
                        el("Maria", "", false, false, 0, 0, 500, 100),
                        el("Salut, ajung la 18:00", "", true, true, 0, 1800, 800, 1950),
                        el("Send now", "", true, false, 800, 1900, 1000, 2100))).ok);
        check("exact dar neclickabil => refuz",
                !HandsGate.revalidate(a, screen("com.whatsapp", 7,
                        el("Maria", "", false, false, 0, 0, 500, 100),
                        el("Salut, ajung la 18:00", "", true, true, 0, 1800, 800, 1950),
                        el("Send", "", false, false, 800, 1900, 1000, 2100))).ok);
        JSONObject disabled = el("Send", "", true, false, 800, 1900, 1000, 2100);
        disabled.put("enabled", false);
        check("exact clicabil dar dezactivat => refuz",
                !HandsGate.revalidate(a, screen("com.whatsapp", 7,
                        el("Maria", "", false, false, 0, 0, 500, 100),
                        el("Salut, ajung la 18:00", "", true, true, 0, 1800, 800, 1950),
                        disabled)).ok);
        JSONObject invisible = el("Send", "", true, false, 800, 1900, 1000, 2100);
        invisible.put("visible", false);
        check("exact clicabil dar invizibil => refuz",
                !HandsGate.revalidate(a, screen("com.whatsapp", 7,
                        el("Maria", "", false, false, 0, 0, 500, 100),
                        el("Salut, ajung la 18:00", "", true, true, 0, 1800, 800, 1950),
                        invisible)).ok);
        HandsGate.Verdict amb = HandsGate.revalidate(a, screen("com.whatsapp", 7,
                el("Maria", "", false, false, 0, 0, 500, 100),
                el("Salut, ajung la 18:00", "", true, true, 0, 1800, 800, 1950),
                el("Send", "", true, false, 800, 1900, 1000, 2100),
                el("Send", "", true, false, 0, 300, 200, 400)));
        check("ambiguu: 2 noduri clicabile exacte => refuz", !amb.ok
                && amb.exactClickableMatches == 2);
        check("nod unic dar coordonatele în afara bounds => refuz",
                !HandsGate.revalidate(a, screen("com.whatsapp", 7,
                        el("Maria", "", false, false, 0, 0, 500, 100),
                        el("Salut, ajung la 18:00", "", true, true, 0, 1800, 800, 1950),
                        el("Send", "", true, false, 0, 300, 200, 400))).ok);
        check("tap fără label => refuz",
                !HandsGate.revalidate(args("com.whatsapp", ""), good).ok);

        // Destinatar / payload: exact, nu subșir.
        check("destinatar contains-only („Maria W.”) => refuz",
                !HandsGate.revalidate(a, screen("com.whatsapp", 7,
                        el("Maria W.", "", false, false, 0, 0, 500, 100),
                        el("Salut, ajung la 18:00", "", true, true, 0, 1800, 800, 1950),
                        el("Send", "", true, false, 800, 1900, 1000, 2100))).ok);
        check("payload contains-only în editabil => refuz",
                !HandsGate.revalidate(a, screen("com.whatsapp", 7,
                        el("Maria", "", false, false, 0, 0, 500, 100),
                        el("Salut, ajung la 18:00!!", "", true, true, 0, 1800, 800, 1950),
                        el("Send", "", true, false, 800, 1900, 1000, 2100))).ok);

        // Swipe: pachet obligatoriu, label nu.
        JSONObject swipe = new JSONObject();
        swipe.put("action", "swipe"); swipe.put("x", 100); swipe.put("y", 800);
        swipe.put("x2", 100); swipe.put("y2", 200);
        swipe.put("package_name", "com.whatsapp");
        check("swipe cu pachet, fără label => ok",
                HandsGate.revalidate(swipe, good).ok);
        swipe.remove("package_name");
        check("swipe fără pachet => refuz", !HandsGate.revalidate(swipe, good).ok);

        // sameWindow: verificarea imediat înainte de dispatch.
        check("sameWindow identic => true", HandsGate.sameWindow(good, goodScreen()));
        check("sameWindow window_id schimbat => false",
                !HandsGate.sameWindow(good, screen("com.whatsapp", 8,
                        el("Send", "", true, false, 800, 1900, 1000, 2100))));
        check("sameWindow pachet schimbat => false",
                !HandsGate.sameWindow(good, screen("com.other.app", 7,
                        el("Send", "", true, false, 800, 1900, 1000, 2100))));
        check("sameWindow ecran fresh null => false",
                !HandsGate.sameWindow(good, null));

        // verifyPostState: dispatch ≠ efect.
        check("post-state ecran identic => neverificat (nu succes)",
                !HandsGate.verifyPostState(a, good, goodScreen()).ok);
        check("post-state text schimbat (mesaj trimis, câmp golit) => verificat",
                HandsGate.verifyPostState(a, good, screen("com.whatsapp", 7,
                        el("Maria", "", false, false, 0, 0, 500, 100),
                        el("", "", true, true, 0, 1800, 800, 1950),
                        el("Send", "", true, false, 800, 1900, 1000, 2100))).ok);
        JSONObject toggled = el("Send", "", true, false, 800, 1900, 1000, 2100);
        toggled.put("checked", true);
        check("post-state checked comutat => verificat",
                HandsGate.verifyPostState(a, good, screen("com.whatsapp", 7,
                        el("Maria", "", false, false, 0, 0, 500, 100),
                        el("Salut, ajung la 18:00", "", true, true, 0, 1800, 800, 1950),
                        toggled)).ok);
        check("post-state ecran null => neverificat",
                !HandsGate.verifyPostState(a, good, null).ok);
        check("post-state pachet gol => neverificat",
                !HandsGate.verifyPostState(a, good, screen("", -1)).ok);

        // Dovada cu numere: 100 payloaduri schimbate => 100 refuzuri, 0 gesturi.
        int refusedPayload = 0;
        for (int i = 0; i < 100; i++) {
            JSONObject changed = screen("com.whatsapp", 7,
                    el("Maria", "", false, false, 0, 0, 500, 100),
                    el("Mesaj SCHIMBAT " + i, "", true, true, 0, 1800, 800, 1950),
                    el("Send", "", true, false, 800, 1900, 1000, 2100));
            if (!HandsGate.revalidate(a, changed).ok) refusedPayload++;
        }
        check("100 payloaduri schimbate => " + refusedPayload + "/100 refuzate, 0 gesturi",
                refusedPayload == 100);

        // 100 schimbări app/fereastră între validare și dispatch => 100 refuzuri.
        int refusedWindow = 0;
        for (int i = 0; i < 100; i++) {
            JSONObject fresh = (i % 2 == 0)
                    ? screen("com.other.app" + i, 7,
                            el("Maria", "", false, false, 0, 0, 500, 100),
                            el("Salut, ajung la 18:00", "", true, true, 0, 1800, 800, 1950),
                            el("Send", "", true, false, 800, 1900, 1000, 2100))
                    : screen("com.whatsapp", 100 + i,
                            el("Maria", "", false, false, 0, 0, 500, 100),
                            el("Salut, ajung la 18:00", "", true, true, 0, 1800, 800, 1950),
                            el("Send", "", true, false, 800, 1900, 1000, 2100));
            boolean wouldDispatch = HandsGate.revalidate(a, fresh).ok
                    && HandsGate.sameWindow(good, fresh);
            if (!wouldDispatch) refusedWindow++;
        }
        check("100 schimbări app/fereastră => " + refusedWindow
                + "/100 anulate înainte de dispatch, 0 gesturi", refusedWindow == 100);

        System.out.println("\nHandsGateTest: " + passed + "/" + (passed + failed)
                + " · payload schimbat refuzat " + refusedPayload + "/100"
                + " · app/fereastră refuzat " + refusedWindow + "/100 · gesturi pe vechi 0");
        System.exit(failed == 0 ? 0 : 1);
    }
}
