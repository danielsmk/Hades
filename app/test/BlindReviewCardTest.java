package io.github.danielsmk.hades;

import java.util.Arrays;
import java.util.Collections;

/**
 * Test determinist JVM pentru BlindReviewCard:
 *   javac -d /tmp/br-test BlindReviewCard.java BlindReviewCardTest.java
 *   java -cp /tmp/br-test io.github.danielsmk.hades.BlindReviewCardTest
 */
public final class BlindReviewCardTest {

    private static int passed = 0, failed = 0;

    private static void check(String name, boolean cond) {
        if (cond) { passed++; System.out.println("  ok " + name); }
        else { failed++; System.out.println("  FAIL " + name); }
    }

    public static void main(String[] args) {
        BlindReviewCard.View agree = BlindReviewCard.from(
                "AGREE", Collections.emptyList(), "");
        check("AGREE chip", agree.chip.equals("DE ACORD"));
        check("AGREE fără confirmare extra", !agree.requiresExtraConfirm);
        check("AGREE buton normal",
                BlindReviewCard.approveLabel(agree, true).equals("Aprob"));

        BlindReviewCard.View obj = BlindReviewCard.from("OBJECTION",
                Arrays.asList(
                        new BlindReviewCard.Reason("high", "src/x.ts", 12, "lipsește verificarea"),
                        new BlindReviewCard.Reason("low", "", 0, "nume neclar"),
                        new BlindReviewCard.Reason("medium", "src/y.ts", 3, "test slab"),
                        new BlindReviewCard.Reason("low", "src/z.ts", 1, "al patrulea")),
                "");
        check("OBJECTION chip", obj.chip.equals("OBIECȚIE"));
        check("OBJECTION linie cu file:line",
                obj.line.contains("src/x.ts:12") && obj.line.contains("lipsește"));
        check("OBJECTION cere confirmare separată", obj.requiresExtraConfirm);
        check("detalii max 3", obj.detailLines.size() == 3);
        check("primul tap armează confirmarea",
                BlindReviewCard.approveLabel(obj, false).equals("Aprob")
                && BlindReviewCard.approveLabel(obj, true)
                        .equals("Confirmă în ciuda obiecției"));

        BlindReviewCard.View un = BlindReviewCard.from(
                "UNAVAILABLE", Collections.emptyList(), "timeout");
        check("UNAVAILABLE chip + cauză cinstită",
                un.chip.equals("INDISPONIBIL") && un.line.contains("timeout")
                && un.line.contains("fără a doua părere"));
        check("UNAVAILABLE nu blochează", !un.requiresExtraConfirm);

        BlindReviewCard.View none = BlindReviewCard.from(null, null, null);
        check("fără review = fără card inventat",
                none.chip.isEmpty() && none.line.isEmpty());
        BlindReviewCard.View weird = BlindReviewCard.from("APPROVE", null, null);
        check("stare necunoscută = fără card", weird.chip.isEmpty());

        System.out.println("blind-review-card: " + passed + "/" + (passed + failed));
        if (failed > 0) System.exit(1);
    }
}
