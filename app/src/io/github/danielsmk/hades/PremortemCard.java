package io.github.danielsmk.hades;

import java.util.ArrayList;
import java.util.List;

/**
 * Cardul pre-mortem înainte de misiune (2026-12-21): chip
 * PRE-MORTEM + linia cu cel mai mare risc + max 3 riscuri cu garda
 * lor în detalii. Un risc high cere confirmare explicită separată
 * (al doilea tap), ca obiecția revizorului orb și verdictul roșu de
 * licență — consultativ, nu veto; decizia rămâne a lui Lord, dar
 * nu se pornește din reflex peste un risc mare numit.
 * Fără riscuri = fără card: liniștea nu se afișează ca garanție.
 * Pur Java (fără Android/org.json), testabil determinist pe JVM;
 * MainActivity extrage câmpurile din JSON și le pasează aici.
 */
public final class PremortemCard {

    public static final class View {
        /** PRE-MORTEM; gol = fără riscuri, nu afișa. */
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

    private PremortemCard() {
    }

    /**
     * @param risks       riscurile, fiecare „risc — gardă: ..." (max 3 afișate)
     * @param maxSeverity high / medium / low (altceva = fără confirmare extra)
     */
    public static View from(List<String> risks, String maxSeverity) {
        List<String> safe = new ArrayList<>();
        if (risks != null) {
            for (String risk : risks) {
                if (risk != null && !risk.trim().isEmpty() && safe.size() < 3) {
                    safe.add(risk.trim());
                }
            }
        }
        if (safe.isEmpty()) {
            // Niciun risc numit: nu inventăm un card de liniște.
            return new View("", "", new ArrayList<>(), false);
        }
        List<String> details = new ArrayList<>();
        for (String risk : safe) {
            details.add("• " + risk);
        }
        String line = safe.size() == 1
                ? "1 risc înainte de start."
                : safe.size() + " riscuri înainte de start.";
        return new View("PRE-MORTEM", line, details,
                "high".equals(maxSeverity));
    }

    /** Eticheta butonului Aprob după primul tap peste un risc high. */
    public static String approveLabel(View view, boolean armed) {
        if (view != null && view.requiresExtraConfirm && armed) {
            return "Confirmă în ciuda riscurilor";
        }
        return "Aprob";
    }
}
