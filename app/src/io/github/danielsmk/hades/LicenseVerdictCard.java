package io.github.danielsmk.hades;

import java.util.ArrayList;
import java.util.List;

/**
 * Cardul verdictului de licență pe patch (gate înainte de harvest,
 * 2026-12-21): chip VERDE / GALBEN / ROȘU + o linie + sursa și
 * motivele în detalii. ROȘU cere confirmare explicită separată
 * (al doilea tap), ca obiecția revizorului orb — nu e veto tehnic,
 * decizia rămâne a lui Lord, dar nu se aprobă din reflex.
 * Pur Java (fără Android/org.json), testabil determinist pe JVM;
 * MainActivity extrage câmpurile din JSON și le pasează aici.
 */
public final class LicenseVerdictCard {

    public static final class View {
        /** VERDE / GALBEN / ROȘU; gol = fără verdict, nu afișa. */
        public final String chip;
        public final String line;
        public final List<String> detailLines;
        public final boolean requiresExtraConfirm;

        View(String chip, String line, List<String> detailLines,
             boolean requiresExtraConfirm) {
            this.chip = chip;
            this.line = line;
            this.detailLines = detailLines;
            this.requiresExtraConfirm = requiresExtraConfirm;
        }
    }

    private LicenseVerdictCard() {
    }

    /**
     * @param verdict green / yellow / red (altceva = fără card)
     * @param source  repo-ul verificat, ex. github.com/x/y
     * @param spdx    id-urile detectate, ex. GPL-3.0-only
     * @param reasons motivele gate-ului (max afișate 3 în detalii)
     */
    public static View from(String verdict, String source, String spdx,
                            List<String> reasons) {
        List<String> safe = reasons == null ? new ArrayList<>() : reasons;
        List<String> details = new ArrayList<>();
        if (source != null && !source.isEmpty()) {
            details.add("• Sursa: " + source
                    + (spdx == null || spdx.isEmpty() ? "" : " (" + spdx + ")"));
        }
        for (int i = 0; i < safe.size() && details.size() < 4; i++) {
            details.add("• " + safe.get(i));
        }
        if ("green".equals(verdict)) {
            return new View("VERDE",
                    "Licență: rescriere liberă, cu atribuire.",
                    details, false);
        }
        if ("yellow".equals(verdict)) {
            return new View("GALBEN",
                    "Licență: doar mecanism clean-room; codul nu intră ca atare.",
                    details, false);
        }
        if ("red".equals(verdict)) {
            return new View("ROȘU",
                    "Licență: nu intră în Hades public.",
                    details, true);
        }
        // Fără verdict / stare necunoscută: nu inventăm un card.
        return new View("", "", details, false);
    }

    /** Eticheta butonului Aprob după primul tap pe un verdict roșu. */
    public static String approveLabel(View view, boolean armed) {
        if (view != null && view.requiresExtraConfirm && armed) {
            return "Confirmă în ciuda licenței";
        }
        return "Aprob";
    }
}
