package io.github.danielsmk.hades;

import java.util.ArrayList;
import java.util.List;

/**
 * Traduce evenimentele interne ale core-ului în stare umană, în română.
 * Evenimentele `loop:*` (stream, provider, final_answer…) nu se afișează
 * niciodată brut în UI-ul principal: stream-urile consecutive se colapsează
 * într-un singur rând „Hades răspunde…”, restul buclei devine „Hades
 * lucrează…”, iar detaliul tehnic rămâne doar în diagnosticul explicit.
 * Pur Java (fără Android), ca să fie testabil determinist pe JVM.
 */
public final class EventHumanizer {

    /** Un rând vizibil în Istoric: etichetă umană + meta (timp / grupare). */
    public static final class Row {
        public final String label;
        public final String meta;
        public final boolean error;

        Row(String label, String meta, boolean error) {
            this.label = label;
            this.meta = meta;
            this.error = error;
        }
    }

    private EventHumanizer() {
    }

    /**
     * @param types   tipurile evenimentelor, de la cel mai nou la cel mai vechi
     * @param times   etichetele de timp corespunzătoare (poate conține "")
     * @param details detaliul uman din payload, dacă există (poate conține "")
     * @param maxRows maxim de rânduri vizibile întoarse
     */
    public static List<Row> humanize(List<String> types, List<String> times,
                                     List<String> details, int maxRows) {
        List<Row> rows = new ArrayList<>();
        int i = 0;
        while (i < types.size() && rows.size() < maxRows) {
            String type = types.get(i) == null ? "" : types.get(i).trim();
            String time = i < times.size() && times.get(i) != null ? times.get(i) : "";
            String detail = i < details.size() && details.get(i) != null
                    ? details.get(i).trim() : "";
            String group = groupOf(type);
            if (group != null) {
                // Colapsează evenimentele consecutive din același grup intern
                // (ex. zeci de loop:provider:stream) într-un singur rând.
                int count = 1;
                while (i + count < types.size()
                        && group.equals(groupOf(types.get(i + count)))) {
                    count++;
                }
                String meta = time;
                if (count > 1) {
                    meta = (meta.isEmpty() ? "" : meta + " · ")
                            + count + " evenimente grupate";
                }
                rows.add(new Row(labelOf(group), meta, "error".equals(group)));
                i += count;
            } else {
                String label = labelOfType(type);
                if (!detail.isEmpty() && detail.length() <= 120
                        && !detail.contains("loop:")) {
                    label = label + " — " + detail;
                }
                rows.add(new Row(label, time, isError(type)));
                i++;
            }
        }
        return rows;
    }

    /** Grupul intern colapsabil al unui tip, sau null dacă nu e intern. */
    static String groupOf(String type) {
        if (type == null) return null;
        String t = type.trim().toLowerCase();
        if (!t.startsWith("loop:")) return null;
        if (t.contains("stream")) return "stream";
        if (t.contains("final_answer") || t.contains("final")) return "final";
        if (t.contains("error") || t.contains("fail")) return "error";
        if (t.contains("tool")) return "tool";
        return "working";
    }

    private static String labelOf(String group) {
        switch (group) {
            case "stream": return "Hades răspunde…";
            case "final": return "Misiune încheiată";
            case "error": return "Ceva n-a mers în buclă";
            case "tool": return "Hades folosește un instrument";
            default: return "Hades lucrează…";
        }
    }

    private static boolean isError(String type) {
        String t = type.toLowerCase();
        return t.contains("error") || t.contains("fail");
    }

    /** Etichetă umană pentru evenimente non-loop; necunoscutele nu se arată brut. */
    private static String labelOfType(String type) {
        String t = type.toLowerCase();
        if (t.contains("approval") || t.contains("aprobare")) return "Aprobare";
        if (t.contains("memory") || t.contains("memorie")) return "Memorie";
        if (t.contains("mission") || t.contains("misiune")) return "Misiune";
        if (t.contains("goal") || t.contains("obiectiv")) return "Obiectiv";
        if (t.contains("job")) return "Job recurent";
        if (t.contains("pair")) return "Pairing dispozitiv";
        if (t.contains("update")) return "Actualizare";
        if (isError(t)) return "Eroare";
        return "Eveniment Hades";
    }
}
