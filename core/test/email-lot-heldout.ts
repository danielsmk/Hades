import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EffectJournal } from "../src/effect-journal.ts";
import { parseCoreEvent } from "../src/event-guard.ts";
import { EventLog } from "../src/core.ts";

let pass = 0, fail = 0;
const ok = (c: boolean, n: string) => { if (c) pass++; else { fail++; console.log("FAIL", n); } };

// jurnal corupt = fail-closed, nu gol tacut
{
  const d = mkdtempSync(join(tmpdir(), "ej-"));
  writeFileSync(join(d, "effect-journal.json"), "{corupt");
  let threw = false;
  try { new EffectJournal(d); } catch { threw = true; }
  ok(threw, "jurnal corupt throw");
}
// concurenta acelasi ID: un efect
{
  const d = mkdtempSync(join(tmpdir(), "ej-"));
  const j = new EffectJournal(d);
  let n = 0;
  const eff = async () => { n++; await new Promise((r) => setTimeout(r, 20)); return "x"; };
  const [a, b] = await Promise.all([
    j.executeOnce({ approvalId: "c1", tool: "job_create", argsHash: "h" }, eff),
    j.executeOnce({ approvalId: "c1", tool: "job_create", argsHash: "h" }, eff),
  ]);
  ok(n === 1 && a.result === "x" && b.result === "x", "concurenta un efect");
}
// guard: extra campuri tolerate, ts gol respins, hash gol respins
ok(parseCoreEvent(JSON.stringify({ seq: 1, ts: "2026-12-21T16:00:00.000Z", type: "x", mission_id: null, caused_by: null, prev_hash: "G", hash: "h", payload: {}, extra: 1 })).ok, "extra tolerat");
ok(!parseCoreEvent(JSON.stringify({ seq: 1, ts: "", type: "x", mission_id: null, caused_by: null, prev_hash: "G", hash: "h", payload: {} })).ok, "ts gol respins");
ok(!parseCoreEvent(JSON.stringify({ seq: 0, ts: "t", type: "x", mission_id: null, caused_by: null, prev_hash: "G", hash: "h", payload: {} })).ok, "seq 0 respins");
// verify nu arunca pe fisier doar cu gunoi
{
  const d = mkdtempSync(join(tmpdir(), "ev-"));
  writeFileSync(join(d, "events.jsonl"), "null\n[]\n42\n");
  const log = new EventLog(d);
  let threw = false, v = null as ReturnType<EventLog["verify"]> | null;
  try { v = log.verify(); } catch { threw = true; }
  ok(!threw && v?.ok === false, "verify gunoi fail-closed");
  log.close();
}
console.log(`email-lot-heldout: ${pass} pass, ${fail} fail`);
if (fail) process.exit(1);
