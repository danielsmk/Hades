// Held-out compozitie trigger -> probe -> status (felia 1, debate 2026-12-21).
// Propunerea trigger-ului nu promite capacitatea daca proba nu e proven.
import { TriggerEngine } from "../src/triggers.ts";
import { ProbeRegistry } from "../src/probe-registry.ts";
import { evaluateWithProbe } from "../src/trigger-probe.ts";

let passed = 0, failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log("  ok", name); }
  else { failed++; console.log("  FAIL", name); }
}
const T = new Date(2026, 11, 21, 10, 0, 0).getTime();
const H = 3600_000;
const rules = [{ id: "s20-online", kind: "device-online" as const, subject: "S20",
  proposalTitle: "{subject} e online — sincronizez?" }];
const ev = (id: string) => ({ id, kind: "device-online" as const, subject: "S20" });

// 1. Proba proven proaspata: propunere neblocata, canClaim true
{
  const reg = new ProbeRegistry();
  reg.register({ id: "sync-s20", label: "Sync S20", claim: "outbox sincronizat" });
  reg.record("sync-s20", { outcome: "pass", evidence: "hash identic", source: "test", at: T - H });
  const out = evaluateWithProbe(new TriggerEngine(rules), reg, "sync-s20", ev("a1"), T);
  check("proven: 1 propunere", out.proposals.length === 1);
  check("proven: neblocata", out.proposals[0]?.blockedByProbe === false);
  check("proven: canClaim + state", out.canClaim === true && out.probe?.state === "proven");
  check("proven: requiresApproval pastrat", out.proposals[0]?.requiresApproval === true);
}
// 2. Never-proven: propunere blocata fail-closed
{
  const reg = new ProbeRegistry();
  reg.register({ id: "sync-s20", label: "Sync S20", claim: "outbox sincronizat" });
  const out = evaluateWithProbe(new TriggerEngine(rules), reg, "sync-s20", ev("b1"), T);
  check("never-proven: propunere blocata",
    out.proposals.length === 1 && out.proposals[0]?.blockedByProbe === true
    && out.canClaim === false && out.probe?.state === "never-proven");
}
// 3. Proba necunoscuta: blocata, probe null, fara crash
{
  const out = evaluateWithProbe(new TriggerEngine(rules), new ProbeRegistry(), "nu-exista", ev("c1"), T);
  check("unknown: blocata + probe null",
    out.proposals[0]?.blockedByProbe === true && out.probe === null && out.canClaim === false);
}
// 4. Stale si failing: blocate
{
  const reg = new ProbeRegistry();
  reg.register({ id: "sync-s20", label: "Sync S20", claim: "x" });
  reg.record("sync-s20", { outcome: "pass", evidence: "vechi", source: "test", at: T - 25 * H });
  const stale = evaluateWithProbe(new TriggerEngine(rules), reg, "sync-s20", ev("d1"), T);
  check("stale: blocata", stale.proposals[0]?.blockedByProbe === true && stale.probe?.state === "stale");
  reg.record("sync-s20", { outcome: "fail", evidence: "404", source: "test", at: T - H });
  const failing = evaluateWithProbe(new TriggerEngine(rules), reg, "sync-s20", ev("d2"), T);
  check("failing: blocata", failing.proposals[0]?.blockedByProbe === true && failing.probe?.state === "failing");
}
// 5. Compozitia pastreaza semantica trigger: fara tranzitie = 0 propuneri
{
  const reg = new ProbeRegistry();
  reg.register({ id: "sync-s20", label: "Sync S20", claim: "x" });
  reg.record("sync-s20", { outcome: "pass", evidence: "ok", source: "test", at: T - H });
  const eng = new TriggerEngine(rules);
  evaluateWithProbe(eng, reg, "sync-s20", ev("e1"), T);
  const out = evaluateWithProbe(eng, reg, "sync-s20", ev("e2"), T + 60_000);
  check("no-transition pastrat", out.proposals.length === 0
    && out.suppressed[0]?.reason === "no-transition" && out.canClaim === true);
}
console.log(`trigger-probe: ${passed}/${passed + failed}`);
if (failed) process.exit(1);
