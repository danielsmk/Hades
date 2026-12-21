import io.github.danielsmk.hades.PremortemCard;

import java.util.Arrays;
import java.util.Collections;

/** Teste JVM deterministe pentru cardul pre-mortem. */
public final class PremortemCardTest {
    private static int passed = 0;
    private static int failed = 0;

    private static void check(String name, boolean cond) {
        if (cond) {
            passed++;
            System.out.println("  ok " + name);
        } else {
            failed++;
            System.out.println("  FAIL " + name);
        }
    }

    public static void main(String[] args) {
        PremortemCard.View v = PremortemCard.from(
                Arrays.asList("Ștergerea atinge prea mult — gardă: backup întâi",
                        "Email la destinatar greșit — gardă: text exact aprobat"),
                "high");
        check("chip PRE-MORTEM", "PRE-MORTEM".equals(v.chip));
        check("linie cu numărul de riscuri", v.line.startsWith("2 riscuri"));
        check("detalii = riscurile cu gardă", v.detailLines.size() == 2
                && v.detailLines.get(0).contains("gardă"));
        check("high cere confirmare extra", v.requiresExtraConfirm);
        check("eticheta armată", "Confirmă în ciuda riscurilor"
                .equals(PremortemCard.approveLabel(v, true)));
        check("eticheta nearmată = Aprob", "Aprob"
                .equals(PremortemCard.approveLabel(v, false)));

        v = PremortemCard.from(
                Collections.singletonList("Update rupe ce mergea — gardă: versiunea veche păstrată"),
                "medium");
        check("medium fără confirmare extra", !v.requiresExtraConfirm);
        check("un risc = linie singular", v.line.startsWith("1 risc"));

        v = PremortemCard.from(
                Arrays.asList("a — gardă: 1", "b — gardă: 2", "c — gardă: 3", "d — gardă: 4"),
                "low");
        check("maxim 3 detalii afișate", v.detailLines.size() == 3);

        v = PremortemCard.from(Collections.emptyList(), "high");
        check("fără riscuri = fără card", v.chip.isEmpty() && !v.requiresExtraConfirm);
        v = PremortemCard.from(null, null);
        check("null = fără card, fără crash", v.chip.isEmpty());
        v = PremortemCard.from(Arrays.asList("  ", null, "risc real — gardă: x"), "necunoscut");
        check("intrări goale filtrate, severitate necunoscută fără confirmare",
                v.detailLines.size() == 1 && !v.requiresExtraConfirm);

        System.out.println("\nPremortemCard: " + passed + " passed, " + failed + " failed");
        if (failed > 0) {
            System.exit(1);
        }
    }
}
