package io.github.danielsmk.hades;

import java.util.Collections;

/** Teste JVM deterministe pentru ShareIntakeCard. */
public final class ShareIntakeCardTest {
    private static int n = 0;

    private static void assertTrue(boolean cond, String mesaj) {
        n += 1;
        if (!cond) throw new AssertionError("EȘEC: " + mesaj);
    }

    public static void main(String[] args) {
        // Card normal: chip, sursă, detalii în ordine titlu/text/url
        ShareIntakeCard.View v = ShareIntakeCard.from("Instagram", "Reel",
                "Uite reelul", "https://instagram.com/reel/ABC/", 1);
        assertTrue("SHARE".equals(v.chip), "chip SHARE");
        assertTrue("Din Instagram".equals(v.line), "linia cu sursa");
        assertTrue(v.detailLines.size() == 3
                && "Reel".equals(v.detailLines.get(0))
                && "https://instagram.com/reel/ABC/".equals(v.detailLines.get(2)),
                "detalii titlu/text/url");

        // Duplicat: spus cinstit în linie, nu card nou
        ShareIntakeCard.View dup = ShareIntakeCard.from("Chrome", "",
                "Uite reelul", "https://instagram.com/reel/ABC/", 2);
        assertTrue(dup.line.contains("primit de 2 ori"), "duplicat numit");
        assertTrue(dup.detailLines.size() == 2, "titlu gol nu inventează linie");

        // Doar URL / doar text: ambele valide
        assertTrue(ShareIntakeCard.from("Chrome", "", "",
                "https://exemplu.ro", 1).detailLines.size() == 1, "doar URL");
        assertTrue(ShareIntakeCard.from("Telegram", "", "notă", "", 1)
                .detailLines.equals(Collections.singletonList("notă")), "doar text");

        // Gol total: fără card inventat
        ShareIntakeCard.View gol = ShareIntakeCard.from("Chrome", "", "  ", null, 1);
        assertTrue(gol.chip.isEmpty() && gol.line.isEmpty()
                && gol.detailLines.isEmpty(), "gol = fără card");

        // Sursă lipsă: numită cinstit, fără crash pe null
        ShareIntakeCard.View faraSursa = ShareIntakeCard.from(null, null, "x", null, 0);
        assertTrue(faraSursa.line.contains("necunoscută"), "sursă necunoscută numită");
        assertTrue(!faraSursa.line.contains("ori"), "contor 0/1 fără mențiune duplicat");

        System.out.println("ShareIntakeCardTest: " + n + "/" + n + " PASS");
    }
}
