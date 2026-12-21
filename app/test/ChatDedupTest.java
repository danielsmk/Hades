package io.github.danielsmk.hades;

/**
 * Test determinist JVM pentru ChatDedup (bug S20 21:04):
 *   javac -d /tmp/cd-test src/io/github/danielsmk/hades/ChatDedup.java \
 *     test/ChatDedupTest.java
 *   java -cp /tmp/cd-test io.github.danielsmk.hades.ChatDedupTest
 */
public final class ChatDedupTest {
    private static int passed = 0, failed = 0;
    private static void check(String name, boolean cond) {
        if (cond) { passed++; System.out.println("  ok " + name); }
        else { failed++; System.out.println("  FAIL " + name); }
    }

    public static void main(String[] args) {
        String answer = "Raportul lui pi identifică 3 riscuri ale memoriei comune: "
                + "(1) otrăvire reciprocă a contextului fără autor/încredere, "
                + "(2) scriere necontrolată, (3) SPOF de securitate. "
                + "Recomandare: adaugă author și confidence în frontmatter.";

        // 1) Duplicat istoric + live -> o singură bulă (live ascunsă)
        check("duplicat identic ascuns", !ChatDedup.shouldShowLive(answer, answer));
        check("duplicat cu spații diferite ascuns",
                !ChatDedup.shouldShowLive(answer.replace(" ", "  \n "), answer));
        // 2) Streaming în curs / istoric vechi -> live vizibilă
        check("live nou vizibil", ChatDedup.shouldShowLive("Răspuns nou…", answer));
        check("live gol vizibil (stare)", ChatDedup.shouldShowLive("", answer));
        check("fara istoric vizibil", ChatDedup.shouldShowLive(answer, ""));

        // 3) Aprobare delegate: card uman, 0 termeni tehnici bruți
        String raw = "delegate_to_pi (sandbox bwrap read-only /work, mediu minim, "
                + "output ≤64KiB, --no-mcp/--no-extensions, provider "
                + "deepseek/deepseek-flash, config pi RO doar "
                + "auth.json+models.json+settings.json, raport în buclă)";
        String human = ChatDedup.humanApproval("delegate_to_pi", raw);
        check("card uman delegate",
                human.equals("Delegare la pi pentru analiză — aprobă o dată"));
        String[] banned = {"bwrap", "--no-mcp", "≤64KiB", "auth.json",
                "delegate_to_pi", "sandbox", "/work"};
        boolean clean = true;
        for (String b : banned) if (human.contains(b)) clean = false;
        check("0 termeni tehnici in card", clean);
        // 4) Fallback necunoscut cu jargon -> generic uman
        check("fallback jargon umanizat",
                !ChatDedup.containsRawTech(ChatDedup.humanApproval("alt_tool", raw)));
        check("summary curat pastrat",
                ChatDedup.humanApproval("alt_tool", "Ceva simplu")
                        .equals("Ceva simplu"));

        System.out.println("ChatDedupTest: " + passed + "/" + (passed + failed));
        if (failed > 0) System.exit(1);
    }
}
