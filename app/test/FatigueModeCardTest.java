package io.github.danielsmk.hades;

import java.util.Arrays;
import java.util.Collections;

/** Teste JVM deterministe pentru FatigueModeCard. */
public final class FatigueModeCardTest {
    private static int n = 0;

    private static void assertTrue(boolean cond, String mesaj) {
        n += 1;
        if (!cond) throw new AssertionError("EȘEC: " + mesaj);
    }

    public static void main(String[] args) {
        // Oprit: fără chip, toggle oferă pornirea, fără etichetă de detaliu
        FatigueModeCard.View oprit = FatigueModeCard.from(false,
                Arrays.asList("Concluzie.", "60/61"), true);
        assertTrue(oprit.chip.isEmpty(), "oprit: fără chip");
        assertTrue(oprit.toggleLabel.contains("pornește"), "oprit: toggle pornește");
        assertTrue(oprit.detailLabel.isEmpty(), "oprit: fără pliere");

        // Pornit: chip, max 3 linii, detaliu pliat etichetat
        FatigueModeCard.View pornit = FatigueModeCard.from(true,
                Arrays.asList("Concluzie.", "60/61 fișiere, 0 regresii",
                        "Pas: publică v0.28", "a patra linie nu intră"), true);
        assertTrue("OBOSEALĂ".equals(pornit.chip), "pornit: chip");
        assertTrue(pornit.toggleLabel.contains("oprește"), "pornit: toggle oprește");
        assertTrue(pornit.lines.size() == 3, "max 3 linii");
        assertTrue("60/61 fișiere, 0 regresii".equals(pornit.lines.get(1)),
                "cifra păstrată exact");
        assertTrue("Detalii (pliate)".equals(pornit.detailLabel), "detaliu pliat");

        // Fără detaliu: fără etichetă inventată
        FatigueModeCard.View faraDetaliu = FatigueModeCard.from(true,
                Collections.singletonList("Gata."), false);
        assertTrue(faraDetaliu.detailLabel.isEmpty(), "fără detaliu, fără etichetă");
        assertTrue(faraDetaliu.lines.size() == 1, "o linie rămâne o linie");

        // Intrări murdare: null/goluri filtrate, fără crash
        FatigueModeCard.View murdar = FatigueModeCard.from(true,
                Arrays.asList(null, "  ", " Singura linie "), false);
        assertTrue(murdar.lines.size() == 1
                && "Singura linie".equals(murdar.lines.get(0)), "null/goluri filtrate");
        FatigueModeCard.View nul = FatigueModeCard.from(true, null, false);
        assertTrue(nul.lines.isEmpty() && "OBOSEALĂ".equals(nul.chip), "linii null = zero linii");

        System.out.println("FatigueModeCardTest: " + n + "/" + n + " PASS");
    }
}
