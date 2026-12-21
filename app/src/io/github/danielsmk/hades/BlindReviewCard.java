package io.github.danielsmk.hades;

import java.util.ArrayList;
import java.util.List;

/**
 * Cardul revizorului orb pe aprobarea lui Lord (design sfătuit cu pi,
 * 2026-12-21): chip compact + o linie, motivele se extind. Verdictul
 * e consultativ — OBJECTION cere doar o confirmare explicită separată
 * (al doilea tap pe Aprob), nu e veto și nu ocolește gate-ul.
 * Pur Java (fără Android/org.json), testabil determinist pe JVM;
 * MainActivity extrage câmpurile din JSON și le pasează aici.
 */
public final class BlindReviewCard {

    public static final class Reason {
        public final String severity;
        public final String file;
        public final int line;
        public final String message;

        public Reason(String severity, String file, int line, String message) {
            this.severity = severity == null ? "" : severity;
            this.file = file == null ? "" : file;
            this.line = line;
            this.message = message == null ? "" : message;
        }
    }

    public static final class View {
        /** DE ACORD / OBIECȚIE / INDISPONIBIL; gol = fără review, nu afișa. */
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

    private BlindReviewCard() {
    }

    /**
     * @param state            AGREE / OBJECTION / UNAVAILABLE (altceva = fără card)
     * @param reasons          motivele revizorului (max afișate 3 în detalii)
     * @param unavailableCause cauza pentru UNAVAILABLE, poate fi gol
     */
    public static View from(String state, List<Reason> reasons,
                            String unavailableCause) {
        List<Reason> safe = reasons == null ? new ArrayList<>() : reasons;
        List<String> details = new ArrayList<>();
        for (int i = 0; i < safe.size() && i < 3; i++) {
            Reason r = safe.get(i);
            String where = r.file.isEmpty() ? ""
                    : " (" + r.file + (r.line > 0 ? ":" + r.line : "") + ")";
            details.add("• [" + r.severity + "]" + where + " " + r.message);
        }
        if ("AGREE".equals(state)) {
            String line = safe.isEmpty()
                    ? "Revizorul orb: de acord, fără obiecții."
                    : "Revizorul orb: de acord — " + safe.get(0).message;
            return new View("DE ACORD", line, details, false);
        }
        if ("OBJECTION".equals(state)) {
            String line = "Revizorul orb obiectează";
            if (!safe.isEmpty()) {
                Reason first = safe.get(0);
                String where = first.file.isEmpty() ? ""
                        : " (" + first.file
                        + (first.line > 0 ? ":" + first.line : "") + ")";
                line += where + ": " + first.message;
            }
            return new View("OBIECȚIE", line, details, true);
        }
        if ("UNAVAILABLE".equals(state)) {
            String cause = unavailableCause == null || unavailableCause.isEmpty()
                    ? "necunoscut" : unavailableCause;
            return new View("INDISPONIBIL",
                    "Revizorul orb indisponibil (" + cause
                            + ") — decizi fără a doua părere.",
                    details, false);
        }
        // Fără review / stare necunoscută: nu inventăm un card.
        return new View("", "", details, false);
    }

    /** Eticheta butonului Aprob după primul tap pe o obiecție. */
    public static String approveLabel(View view, boolean armed) {
        if (view != null && view.requiresExtraConfirm && armed) {
            return "Confirmă în ciuda obiecției";
        }
        return "Aprob";
    }
}
