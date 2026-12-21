package io.github.danielsmk.hades;

import java.util.ArrayList;
import java.util.List;

/**
 * Test determinist JVM pentru recuperarea idempotentă din app (felia 1):
 *   javac -d /tmp/or-test src/io/github/danielsmk/hades/OperationRecovery.java \
 *     test/OperationRecoveryTest.java
 *   java -cp /tmp/or-test io.github.danielsmk.hades.OperationRecoveryTest
 * Invariant: livrare incertă nu produce niciodată retrimis automat;
 * starea rămâne identificabilă per ID; anularea nu se pretinde reușită.
 */
public final class OperationRecoveryTest {
    private static int passed = 0, failed = 0;
    private static void check(String name, boolean cond) {
        if (cond) { passed++; System.out.println("  ok " + name); }
        else { failed++; System.out.println("  FAIL " + name); }
    }

    private static OperationRecovery.Record rec(String state, boolean confirmed) {
        return new OperationRecovery.Record(
                OperationRecovery.newOperationId(), "fă raportul", "conv-1",
                state, confirmed, 1000L, 1000L);
    }

    public static void main(String[] args) {
        // 1) ID generat trece contractul core-ului, unic per acțiune
        String a = OperationRecovery.newOperationId();
        String b = OperationRecovery.newOperationId();
        check("id valid contract core", OperationRecovery.isValidId(a));
        check("id unic", !a.equals(b));
        check("id invalid respins", !OperationRecovery.isValidId("x")
                && !OperationRecovery.isValidId("are spații în el")
                && !OperationRecovery.isValidId(null));

        // 2) Trimitere confirmată / replay idempotent
        OperationRecovery.Record r = rec(OperationRecovery.SENDING, false);
        OperationRecovery.applySendResult(r, 202, null, 2000L);
        check("202 -> confirmat queued", r.confirmed && "queued".equals(r.state));
        OperationRecovery.Record replay = rec(OperationRecovery.UNKNOWN, false);
        OperationRecovery.applySendResult(replay, 202, "running", 2000L);
        check("retry replay -> starea core, fără efect nou",
                replay.confirmed && "running".equals(replay.state));

        // 3) Răspuns pierdut / rețea / 5xx = unknown, de verificat pe ID
        for (int code : new int[]{0, 500, 502, 503}) {
            OperationRecovery.Record u = rec(OperationRecovery.SENDING, false);
            OperationRecovery.applySendResult(u, code, null, 2000L);
            check("cod " + code + " -> unknown + status check",
                    OperationRecovery.UNKNOWN.equals(u.state)
                            && OperationRecovery.needsStatusCheck(u)
                            && !u.confirmed);
        }

        // 4) Refuz înainte de efect (400/401/403) = sigur neacceptat
        for (int code : new int[]{400, 401, 403}) {
            OperationRecovery.Record u = rec(OperationRecovery.SENDING, false);
            OperationRecovery.applySendResult(u, code, null, 2000L);
            check("cod " + code + " -> not_found, fără check automat",
                    OperationRecovery.NOT_FOUND.equals(u.state)
                            && !OperationRecovery.needsStatusCheck(u));
        }

        // 5) Conflict de cheie = terminal, nu se reia
        OperationRecovery.Record c = rec(OperationRecovery.SENDING, false);
        OperationRecovery.applySendResult(c, 409, null, 2000L);
        check("409 -> conflict terminal",
                OperationRecovery.isTerminal(c.state)
                        && !OperationRecovery.needsStatusCheck(c));

        // 6) Status la reconectare: adoptă starea core per ID
        OperationRecovery.Record s = rec(OperationRecovery.UNKNOWN, false);
        OperationRecovery.applyStatusResult(s, 200, "awaiting_approval", 3000L);
        check("status 200 -> stare core + confirmat",
                s.confirmed && "awaiting_approval".equals(s.state));
        OperationRecovery.applyStatusResult(s, 200, "done", 4000L);
        check("status done -> terminal, fără check",
                OperationRecovery.isTerminal(s.state)
                        && !OperationRecovery.needsStatusCheck(s));

        // 7) 404: neconfirmat -> decizie explicită; confirmat -> uncertain
        OperationRecovery.Record n1 = rec(OperationRecovery.UNKNOWN, false);
        OperationRecovery.applyStatusResult(n1, 404, null, 3000L);
        check("404 neconfirmat -> not_found",
                OperationRecovery.NOT_FOUND.equals(n1.state));
        OperationRecovery.Record n2 = rec("queued", true);
        OperationRecovery.applyStatusResult(n2, 404, null, 3000L);
        check("404 confirmat -> uncertain terminal (fără reluare)",
                "uncertain".equals(n2.state)
                        && OperationRecovery.isTerminal(n2.state));

        // 8) Eroare la status check: starea rămâne, se reîncearcă
        OperationRecovery.Record e = rec(OperationRecovery.UNKNOWN, false);
        OperationRecovery.applyStatusResult(e, 0, null, 3000L);
        check("status rețea -> rămâne unknown",
                OperationRecovery.UNKNOWN.equals(e.state)
                        && OperationRecovery.needsStatusCheck(e));
        OperationRecovery.applyStatusResult(e, 401, null, 3000L);
        check("status 401 -> rămâne unknown",
                OperationRecovery.UNKNOWN.equals(e.state));

        // 9) Anulare: reușită, 404, 409 (recitește, nu pretinde anulat)
        OperationRecovery.Record k = rec("queued", true);
        check("queued anulabil", OperationRecovery.cancellable(k));
        check("cancel 200 -> cancelled",
                !OperationRecovery.applyCancelResult(k, 200, 3000L)
                        && "cancelled".equals(k.state));
        OperationRecovery.Record k2 = rec("running", true);
        check("running NU e anulabil în UI", !OperationRecovery.cancellable(k2));
        check("cancel 409 -> recitește status, stare neschimbată",
                OperationRecovery.applyCancelResult(k2, 409, 3000L)
                        && "running".equals(k2.state));
        OperationRecovery.Record k3 = rec(OperationRecovery.UNKNOWN, false);
        check("unknown anulabil (core poate avea-o în coadă)",
                OperationRecovery.cancellable(k3));
        OperationRecovery.applyCancelResult(k3, 404, 3000L);
        check("cancel 404 neconfirmat -> not_found",
                OperationRecovery.NOT_FOUND.equals(k3.state));
        OperationRecovery.Record k4 = rec("done", true);
        check("done nu e anulabil", !OperationRecovery.cancellable(k4));

        // 10) Retry manual același text neconfirmat refolosește ID-ul;
        //     confirmat = misiune nouă intenționată, nu se refolosește
        List<OperationRecovery.Record> list = new ArrayList<>();
        OperationRecovery.Record first = rec(OperationRecovery.UNKNOWN, false);
        list.add(first);
        check("retry același text -> același ID",
                OperationRecovery.findReusable(list, "fă raportul", "conv-1") == first);
        check("alt text -> ID nou",
                OperationRecovery.findReusable(list, "altceva", "conv-1") == null);
        check("altă conversație -> ID nou",
                OperationRecovery.findReusable(list, "fă raportul", "conv-2") == null);
        first.confirmed = true;
        first.state = "running";
        check("confirmat nu se refolosește",
                OperationRecovery.findReusable(list, "fă raportul", "conv-1") == null);

        // 11) Proces mort în timpul trimiterii: sending -> unknown la pornire
        List<OperationRecovery.Record> dead = new ArrayList<>();
        dead.add(rec(OperationRecovery.SENDING, false));
        dead.add(rec("queued", true));
        OperationRecovery.normalizeOnLoad(dead);
        check("sending rămas -> unknown",
                OperationRecovery.UNKNOWN.equals(dead.get(0).state));
        check("queued neatins", "queued".equals(dead.get(1).state));

        // 12) Serializare dus-întors, inclusiv text cu tab/newline/backslash
        List<OperationRecovery.Record> orig = new ArrayList<>();
        OperationRecovery.Record weird = new OperationRecovery.Record(
                OperationRecovery.newOperationId(),
                "linie1\nlinie2\tcu tab \\ și diacritice șțâ",
                "conv-x", OperationRecovery.UNKNOWN, false, 111L, 222L);
        orig.add(weird);
        orig.add(rec("done", true));
        List<OperationRecovery.Record> back = OperationRecovery.deserialize(
                OperationRecovery.serialize(orig));
        check("roundtrip număr", back.size() == 2);
        check("roundtrip text exact", back.get(0).text.equals(weird.text)
                && back.get(0).operationId.equals(weird.operationId)
                && back.get(0).createdAtMs == 111L
                && !back.get(0).confirmed);
        check("deserialize gol/corupt fără excepție",
                OperationRecovery.deserialize("").isEmpty()
                        && OperationRecovery.deserialize(null).isEmpty()
                        && OperationRecovery.deserialize("gunoi\n\t\t").isEmpty());

        // 13) Prune: terminalele vechi pleacă, neterminalele niciodată
        List<OperationRecovery.Record> many = new ArrayList<>();
        for (int i = 0; i < 25; i++) {
            OperationRecovery.Record t = rec("done", true);
            t.updatedAtMs = 1000L + i;
            many.add(t);
        }
        OperationRecovery.Record alive = rec(OperationRecovery.UNKNOWN, false);
        alive.updatedAtMs = 1L; // cel mai vechi, dar neterminal
        many.add(alive);
        List<OperationRecovery.Record> pruned = OperationRecovery.prune(many);
        check("prune la plafon", pruned.size() == OperationRecovery.MAX_RECORDS);
        check("neterminalul supraviețuiește prune-ului", pruned.contains(alive));

        // 14) Texte umane: toate stările au text RO scurt, fără jargon brut
        String[] states = {OperationRecovery.SENDING, OperationRecovery.UNKNOWN,
                OperationRecovery.NOT_FOUND, OperationRecovery.CONFLICT,
                "queued", "running", "awaiting_approval",
                "approved_pending_exec", "executing", "pending_device",
                "delivered_uncertain", "done", "error", "rejected",
                "timeout", "cancelled", "uncertain"};
        boolean humanOk = true;
        for (String st : states) {
            String h = OperationRecovery.humanState(st);
            if (h.isEmpty() || h.contains(st) || h.contains("operation")
                    || h.contains("_")) humanOk = false;
        }
        check("texte umane RO fără termeni bruți (" + states.length + " stări)",
                humanOk);

        System.out.println("OperationRecoveryTest: " + passed + "/"
                + (passed + failed));
        if (failed > 0) System.exit(1);
    }
}
