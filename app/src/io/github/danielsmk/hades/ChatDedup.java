package io.github.danielsmk.hades;

/**
 * Reconciliere istoric vs live + umanizare aprobare în chat.
 * Bug S20 21:04: același răspuns apărea ca bulă istoric ȘI bulă live,
 * iar aprobarea delegate_to_pi afișa text tehnic brut în corpul mesajului.
 * Pur JVM, testabil fără Android.
 */
public final class ChatDedup {

    private ChatDedup() {}

    /** Normalizare pentru comparație: spații colapsate, fără margini. */
    public static String normalize(String s) {
        if (s == null) return "";
        return s.replaceAll("\\s+", " ").trim();
    }

    /** Același mesaj final? Compară pe conținut normalizat (hash implicit). */
    public static boolean sameMessage(String a, String b) {
        String na = normalize(a);
        return !na.isEmpty() && na.equals(normalize(b));
    }

    /**
     * Bula live se arată doar dacă istoricul nu conține deja același
     * răspuns final. În timpul streaming-ului (istoric vechi diferit)
     * rămâne vizibilă; după refresh-ul istoricului dispare dublura.
     */
    public static boolean shouldShowLive(String liveText, String lastHistoryAssistantText) {
        if (normalize(liveText).isEmpty()) return true;
        return !sameMessage(liveText, lastHistoryAssistantText);
    }

    /**
     * Card uman scurt pentru aprobare, fără termeni tehnici bruți.
     * Detaliul exact (digest + text) rămâne în cardul de aprobare.
     */
    public static String humanApproval(String tool, String summary) {
        String t = tool == null ? "" : tool.trim();
        switch (t) {
            case "delegate_to_pi":
                return "Delegare la pi pentru analiză — aprobă o dată";
            case "write_file":
                return "Scriere de fișier — aprobă o dată";
            case "web_search":
                return "Căutare pe web — aprobă o dată";
            case "web_fetch":
                return "Citire pagină web — aprobă o dată";
            case "github_search":
                return "Căutare pe GitHub — aprobă o dată";
            case "create_artifact":
                return "Creare artefact — aprobă o dată";
            case "memory_proposal":
                return "Propunere de memorie — aprobă o dată";
            case "settings_update":
                return "Schimbare de setări — aprobă o dată";
            default:
                break;
        }
        // Fallback: dacă summary-ul conține jargon tehnic, nu-l afișa brut.
        String s = summary == null ? "" : summary.trim();
        if (s.isEmpty() || containsRawTech(s)) {
            return "Aprobare necesară — aprobă o dată";
        }
        return s;
    }

    public static boolean containsRawTech(String s) {
        if (s == null) return false;
        String[] raw = {"bwrap", "--no-mcp", "--no-extensions", "≤64KiB",
                "64KiB", "auth.json", "models.json", "settings.json",
                "delegate_to_pi", "sandbox", "/work"};
        for (String r : raw) {
            if (s.contains(r)) return true;
        }
        return false;
    }
}
