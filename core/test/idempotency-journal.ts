import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EffectJournal } from "../src/effect-journal.ts";

let pass = 0, fail = 0;
const ok = (c: boolean, name: string) => { if (c) { pass++; } else { fail++; console.log("FAIL", name); } };
const dir = () => mkdtempSync(join(tmpdir(), "ej-"));

// 1. același ID+hash: un singur efect, replay = rezultat existent
{
  const j = new EffectJournal(dir());
  let n = 0;
  const eff = async () => { n++; return "artifact-1"; };
  const a = await j.executeOnce({ approvalId: "a1", tool: "create_artifact", argsHash: "h1" }, eff);
  const b = await j.executeOnce({ approvalId: "a1", tool: "create_artifact", argsHash: "h1" }, eff);
  ok(n === 1 && a.result === "artifact-1" && b.result === "artifact-1" && b.replayed === true, "replay un efect");
}
// 2. același ID, hash diferit: conflict, zero efect nou
{
  const j = new EffectJournal(dir());
  let n = 0;
  await j.executeOnce({ approvalId: "a2", tool: "job_create", argsHash: "h1" }, async () => { n++; return "job-1"; });
  let threw = false;
  try { await j.executeOnce({ approvalId: "a2", tool: "job_create", argsHash: "h2" }, async () => { n++; return "job-2"; }); }
  catch { threw = true; }
  ok(threw && n === 1, "conflict hash respins");
}
// 3. crash după started (efect făcut, completed nescris): restart = uncertain, fără retry
{
  const d = dir();
  const j1 = new EffectJournal(d);
  j1.prepare("a3", "create_artifact", "h1");
  j1.markStarted("a3");
  // efectul s-a produs în sink, procesul a căzut înainte de completed
  const j2 = new EffectJournal(d);
  let n = 0;
  const r = await j2.executeOnce({ approvalId: "a3", tool: "create_artifact", argsHash: "h1" }, async () => { n++; return "dup"; });
  ok(n === 0 && r.state === "uncertain", "started la restart = uncertain fără retry");
  ok(j2.get("a3")?.state === "uncertain", "uncertain persistat");
}
// 4. crash după prepared, înainte de dispatch: reluarea = un efect
{
  const d = dir();
  new EffectJournal(d).prepare("a4", "write_file", "h1");
  const j2 = new EffectJournal(d);
  let n = 0;
  const r = await j2.executeOnce({ approvalId: "a4", tool: "write_file", argsHash: "h1" }, async () => { n++; return "scris"; });
  ok(n === 1 && r.state === "completed", "prepared reluat o dată");
}
// 5. reconcile: started dar efect verificabil existent = completed fără re-execuție
{
  const d = dir();
  const j1 = new EffectJournal(d);
  j1.prepare("a5", "write_file", "h1"); j1.markStarted("a5");
  const j2 = new EffectJournal(d);
  let n = 0;
  const r = await j2.executeOnce({ approvalId: "a5", tool: "write_file", argsHash: "h1" },
    async () => { n++; return "dup"; }, async () => "scris deja");
  ok(n === 0 && r.state === "completed" && r.result === "scris deja", "reconcile fără duplicat");
}
// 6. eroare în efect: rămâne started->uncertain la retry, nu completed fals
{
  const j = new EffectJournal(dir());
  let n = 0;
  try { await j.executeOnce({ approvalId: "a6", tool: "job_create", argsHash: "h" }, async () => { n++; throw new Error("boom"); }); } catch {}
  const r = await j.executeOnce({ approvalId: "a6", tool: "job_create", argsHash: "h" }, async () => { n++; return "x"; });
  ok(n === 1 && r.state === "uncertain", "eroare efect = uncertain, fără retry orb");
}
// 7. fără payload sensibil: jurnalul nu conține argumentele
{
  const d = dir();
  const j = new EffectJournal(d);
  await j.executeOnce({ approvalId: "a7", tool: "write_file", argsHash: "abc" }, async () => "ok");
  const raw = readFileSync(join(d, "effect-journal.json"), "utf8");
  ok(!raw.includes("content") && raw.includes("abc"), "doar hash, fără payload");
}
console.log(`idempotency-journal: ${pass} pass, ${fail} fail`);
if (fail) process.exit(1);
