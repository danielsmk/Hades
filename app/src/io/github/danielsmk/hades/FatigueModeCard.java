package io.github.danielsmk.hades;

import java.util.ArrayList;
import java.util.List;

/**
 * Mod Oboseală în app (2026-12-21): toggle cu un tap; pornit,
 * răspunsul se arată în max 3 rânduri (concluzie + cifra-cheie +
 * pas), detaliul pliat sub etichetă. Oglindă a core
 * response-style.ts — core-ul formatează, cardul doar afișează ce
 * primește, fără să taie cifra și fără să inventeze linii.
 * Pur Java (fără Android/org.json), testabil determinist pe JVM;
 * MainActivity pasează câmpurile și ține starea toggle-ului.
 */
public final class FatigueModeCard {

    public static final class View {
        /** OBOSEALĂ când e pornit; gol = oprit, fără chip. */
        public final String chip;
        public final String toggleLabel;
        public final List<String> lines;
        /** „Detalii (pliate)" sau gol când nu e nimic de pliat. */
        public final String detailLabel;

        View(String chip, String toggleLabel, List<String> lines, String detailLabel) {
            this.chip = chip;
            this.toggleLabel = toggleLabel;
            this.lines = lines;
            this.detailLabel = detailLabel;
        }
    }

    private FatigueModeCard() {
    }

    /**
     * @param active      modul pornit și neexpirat (decis de core/app)
     * @param lines       liniile formatate de core (max 3 afișate)
     * @param hasDetail   există detaliu pliat de arătat la tap
     */
    public static View from(boolean active, List<String> lines, boolean hasDetail) {
        List<String> safe = new ArrayList<>();
        if (lines != null) {
            for (String line : lines) {
                if (line != null && !line.trim().isEmpty() && safe.size() < 3) {
                    safe.add(line.trim());
                }
            }
        }
        if (!active) {
            return new View("", "Mod Oboseală: pornește", safe, "");
        }
        return new View("OBOSEALĂ", "Mod Oboseală: oprește", safe,
                hasDetail ? "Detalii (pliate)" : "");
    }
}
