package io.github.danielsmk.hades;

import java.util.Arrays;
import java.util.Collections;

/**
 * Test determinist JVM pentru LicenseVerdictCard:
 *   javac -d /tmp/lv-test LicenseVerdictCard.java LicenseVerdictCardTest.java
 *   java -cp /tmp/lv-test io.github.danielsmk.hades.LicenseVerdictCardTest
 */
public final class LicenseVerdictCardTest {

    private static int passed = 0, failed = 0;

    private static void check(String name, boolean cond) {
        if (cond) { passed++; System.out.println("  ok " + name); }
        else { failed++; System.out.println("  FAIL " + name); }
    }

    public static void main(String[] args) {
        LicenseVerdictCard.View green = LicenseVerdictCard.from(
                "green", "github.com/x/mit", "MIT",
                Arrays.asList("MIT: adaptare liberă, cu atribuire"));
        check("green chip VERDE", green.chip.equals("VERDE"));
        check("green fără confirmare extra", !green.requiresExtraConfirm);
        check("green detalii poartă sursa+SPDX",
                green.detailLines.get(0).contains("github.com/x/mit")
                        && green.detailLines.get(0).contains("MIT"));

        LicenseVerdictCard.View yellow = LicenseVerdictCard.from(
                "yellow", "github.com/x/gpl", "GPL-3.0-only",
                Arrays.asList("doar mecanism clean-room"));
        check("yellow chip GALBEN", yellow.chip.equals("GALBEN"));
        check("yellow linie clean-room", yellow.line.contains("clean-room"));
        check("yellow fără confirmare extra", !yellow.requiresExtraConfirm);

        LicenseVerdictCard.View red = LicenseVerdictCard.from(
                "red", "github.com/x/none", "NONE", Collections.emptyList());
        check("red chip ROȘU", red.chip.equals("ROȘU"));
        check("red cere confirmare extra", red.requiresExtraConfirm);
        check("red buton armat",
                LicenseVerdictCard.approveLabel(red, true)
                        .equals("Confirmă în ciuda licenței"));
        check("red buton nearmat normal",
                LicenseVerdictCard.approveLabel(red, false).equals("Aprob"));

        LicenseVerdictCard.View none = LicenseVerdictCard.from(
                "", "", "", null);
        check("fără verdict = fără card", none.chip.isEmpty());
        LicenseVerdictCard.View bogus = LicenseVerdictCard.from(
                "purple", "x", "y", null);
        check("verdict necunoscut = fără card", bogus.chip.isEmpty());

        LicenseVerdictCard.View many = LicenseVerdictCard.from(
                "yellow", "github.com/x/y", "GPL-3.0-only",
                Arrays.asList("a", "b", "c", "d", "e"));
        check("detalii mărginite la 4", many.detailLines.size() == 4);

        System.out.println("\nlicense-verdict-card: " + passed + "/"
                + (passed + failed) + " PASS");
        if (failed > 0) System.exit(1);
    }
}
