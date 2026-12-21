package io.github.danielsmk.hades;

import java.util.ArrayList;
import java.util.List;

/**
 * Test determinist JVM pentru EventHumanizer:
 *   javac -d /tmp/eh-test src/io/github/danielsmk/hades/EventHumanizer.java \
 *     test/EventHumanizerTest.java
 *   java -cp /tmp/eh-test io.github.danielsmk.hades.EventHumanizerTest
 * Cazul din bug (poză S20 20:19): 50 de loop:provider:stream trebuie să
 * devină maxim 1 rând vizibil grupat, 0 rânduri loop:* brute.
 */
public final class EventHumanizerTest {

    private static int passed = 0, failed = 0;

    private static void check(String name, boolean cond) {
        if (cond) { passed++; System.out.println("  ok " + name); }
        else { failed++; System.out.println("  FAIL " + name); }
    }

    private static List<String> repeat(String s, int n) {
        List<String> out = new ArrayList<>();
        for (int i = 0; i < n; i++) out.add(s);
        return out;
    }

    public static void main(String[] args) {
        // 1) 50 stream consecutive -> 1 rând grupat, 0 brut
        List<EventHumanizer.Row> rows = EventHumanizer.humanize(
                repeat("loop:provider:stream", 50),
                repeat("20 dec. 20:19", 50), repeat("", 50), 30);
        check("50 stream -> 1 rand", rows.size() == 1);
        check("eticheta umana", rows.get(0).label.equals("Hades răspunde…"));
        check("meta grupare", rows.get(0).meta.contains("50 evenimente grupate"));
        check("0 loop: brut", rows.stream()
                .noneMatch(r -> (r.label + r.meta).contains("loop:")));

        // 2) Scenariul din poză: stream-uri + final_answer amestecate
        List<String> types = new ArrayList<>();
        types.add("loop:final_answer");
        types.addAll(repeat("loop:provider:stream", 37));
        types.add("loop:final_answer");
        types.addAll(repeat("loop:provider:stream", 12));
        rows = EventHumanizer.humanize(types, repeat("20 dec. 20:19", types.size()),
                repeat("", types.size()), 30);
        check("amestec -> 4 randuri", rows.size() == 4);
        check("final uman", rows.get(0).label.equals("Misiune încheiată"));
        check("0 loop: brut in amestec", rows.stream()
                .noneMatch(r -> (r.label + r.meta).contains("loop:")));

        // 3) Alte loop:* interne nu apar brut
        rows = EventHumanizer.humanize(
                List.of("loop:provider:start", "loop:tool:call", "loop:error:timeout",
                        "loop:compact", "approval:decided", "ceva_necunoscut_xyz"),
                repeat("", 6), repeat("", 6), 30);
        check("toate loop:* umanizate", rows.stream()
                .noneMatch(r -> (r.label + r.meta).contains("loop:")));
        check("eroare marcata", rows.stream().anyMatch(r -> r.error));
        check("necunoscut generic", rows.get(rows.size() - 1).label.equals("Eveniment Hades"));

        // 4) Limită de rânduri respectată
        rows = EventHumanizer.humanize(repeat("approval:decided", 100),
                repeat("", 100), repeat("", 100), 30);
        check("max 30 randuri", rows.size() == 30);

        System.out.println("EventHumanizerTest: " + passed + " passed, " + failed + " failed");
        if (failed > 0) System.exit(1);
    }
}
