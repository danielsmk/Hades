package io.github.danielsmk.hades;

import java.util.ArrayList;
import java.util.List;

/**
 * Cardul de share în app (2026-12-21): ce a venit prin Share din
 * altă app, cu sursa numită și duplicatul spus cinstit („primit de
 * 2 ori", nu card nou de fiecare dată). Oglindă a core
 * share-intake.ts — core-ul deduplică și curăță URL-ul, cardul doar
 * afișează. Pur Java (fără Android/org.json), testabil pe JVM;
 * ShareActivity/MainActivity pasează câmpurile.
 */
public final class ShareIntakeCard {

    public static final class View {
        /** SHARE; gol = nimic de afișat. */
        public final String chip;
        public final String line;
        public final List<String> detailLines;

        View(String chip, String line, List<String> detailLines) {
            this.chip = chip;
            this.line = line;
            this.detailLines = detailLines;
        }
    }

    private ShareIntakeCard() {
    }

    /**
     * @param source      sursa citibilă (Instagram, Chrome, pachet brut)
     * @param title       titlul primit, poate fi gol
     * @param text        textul primit, poate fi gol dacă e doar URL
     * @param url         URL curățat de core, poate fi gol
     * @param receivedTimes de câte ori a fost primit același conținut
     */
    public static View from(String source, String title, String text,
                            String url, int receivedTimes) {
        String safeText = text == null ? "" : text.trim();
        String safeUrl = url == null ? "" : url.trim();
        if (safeText.isEmpty() && safeUrl.isEmpty()) {
            return new View("", "", new ArrayList<>());
        }
        String safeSource = source == null || source.trim().isEmpty()
                ? "necunoscută" : source.trim();
        String line = "Din " + safeSource;
        if (receivedTimes > 1) {
            line += " · primit de " + receivedTimes + " ori";
        }
        List<String> details = new ArrayList<>();
        if (title != null && !title.trim().isEmpty()) {
            details.add(title.trim());
        }
        if (!safeText.isEmpty()) {
            details.add(safeText);
        }
        if (!safeUrl.isEmpty()) {
            details.add(safeUrl);
        }
        return new View("SHARE", line, details);
    }
}
