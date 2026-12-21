import { mkdtempSync, writeFileSync, appendFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";
import { EventLog } from "../src/core.ts";
import { parseCoreEvent } from "../src/event-guard.ts";

let pass = 0, fail = 0;
const ok = (c: boolean, name: string) => { if (c) { pass++; } else { fail++; console.log("FAIL", name); } };
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
function ev(seq: number, prev: string) {
  const base = { seq, ts: new Date().toISOString(), type: "t", mission_id: null, caused_by: null, prev_hash: prev, payload: {} };
  return { ...base, hash: sha(JSON.stringify(base)) };
}

// guard: forme invalide respinse determinist
for (const [name, line] of [
  ["null", "null"], ["array", "[]"], ["primitiv", "42"], ["string", "\"x\""],
  ["lipsa campuri", JSON.stringify({ seq: 1 })],
  ["seq negativ", JSON.stringify({ ...ev(1, "GENESIS"), seq: -1 })],
  ["seq float", JSON.stringify({ ...ev(1, "GENESIS"), seq: 1.5 })],
  ["payload array", JSON.stringify({ ...ev(1, "GENESIS"), payload: [] })],
  ["mission_id numar", JSON.stringify({ ...ev(1, "GENESIS"), mission_id: 7 })],
  ["json invalid", "{nu-i json"],
] as const) {
  const r = parseCoreEvent(line);
  ok(r.ok === false && typeof r.reason === "string" && r.reason.length > 0, `guard respinge ${name}`);
}
ok(parseCoreEvent(JSON.stringify(ev(1, "GENESIS"))).ok === true, "guard accepta valid");

// verify(): corupere in interior = fail determinist, fara exceptie
{
  const d = mkdtempSync(join(tmpdir(), "ev-"));
  const e1 = ev(1, "GENESIS"), e2 = ev(2, e1.hash);
  writeFileSync(join(d, "events.jsonl"),
    JSON.stringify(e1) + "\nnull\n" + JSON.stringify(e2) + "\n");
  const log = new EventLog(d);
  let v: ReturnType<EventLog["verify"]> | null = null, threw = false;
  try { v = log.verify(); } catch { threw = true; }
  ok(!threw && v !== null && v.ok === false, "verify null interior fail-closed");
  log.close();
}
// linie JSON invalida in interior nu trece
{
  const d = mkdtempSync(join(tmpdir(), "ev-"));
  const e1 = ev(1, "GENESIS"), e2 = ev(2, e1.hash);
  writeFileSync(join(d, "events.jsonl"),
    JSON.stringify(e1) + "\n{corupt\n" + JSON.stringify(e2) + "\n");
  const log = new EventLog(d);
  ok(log.verify().ok === false, "verify json corupt interior");
  log.close();
}
// primul eveniment seq>1 fara arhiva = lant rupt (inregistrare omisa)
{
  const d = mkdtempSync(join(tmpdir(), "ev-"));
  writeFileSync(join(d, "events.jsonl"), JSON.stringify(ev(5, "abc")) + "\n");
  const log = new EventLog(d);
  ok(log.verify().ok === false, "seq initial >1 respins");
  log.close();
}
// tail invalid nu bootstrap-eaza seq/hash: append continua de la ultimul valid
{
  const d = mkdtempSync(join(tmpdir(), "ev-"));
  const e1 = ev(1, "GENESIS");
  writeFileSync(join(d, "events.jsonl"),
    JSON.stringify(e1) + "\n" + JSON.stringify({ seq: 999, hash: "fals" }) + "\n");
  const log = new EventLog(d);
  const appended = log.append("dupa", {});
  ok(appended.seq === 2 && appended.prev_hash === e1.hash, "tail invalid ignorat la bootstrap");
  log.close();
}
// log valid ramane verde + ultima linie taiata la scriere tolerata in tail
{
  const d = mkdtempSync(join(tmpdir(), "ev-"));
  const log = new EventLog(d);
  log.append("a", {}); log.append("b", {});
  ok(log.verify().ok === true, "log valid verde");
  log.close();
  appendFileSync(join(d, "events.jsonl"), "{\"seq\":3,\"ts\":\"taiat");
  const log2 = new EventLog(d);
  const a = log2.append("c", {});
  ok(a.seq === 3, "linie taiata la coada tolerata");
  log2.close();
}
console.log(`events-validation: ${pass} pass, ${fail} fail`);
if (fail) process.exit(1);
