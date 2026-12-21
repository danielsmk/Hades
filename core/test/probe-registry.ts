// Registru de probe vii: proven/stale/failing/never-proven,
// fail-closed la promisiuni, dovadă din viitor ignorată, serializare.
// Timp injectat, determinist.
import { ProbeRegistry, formatAge } from "../src/probe-registry.ts";

let passed = 0, failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log("  ok", name); }
  else { failed++; console.log("  FAIL", name); }
}

const H = 60 * 60 * 1000;
const NOW = new Date(2026, 11, 21, 10, 0, 0).getTime();

const reg = new ProbeRegistry();
reg.register({ id: "update-s20", label: "Update din app pe S20",
  claim: "v0.19 instalat din app, hash identic" });
reg.register({ id: "gbrain-link", label: "Legătura Hades→GBrain",
  claim: "recall prin GBrain de pe tailnet" });
reg.register({ id: "voce-ro", label: "Voce RO",
  claim: "TTS românesc clar", freshWindowMs: 7 * 24 * H });

// 1. Fără dovadă = neverificat, nu se promite
let st = reg.status("gbrain-link", NOW)!;
check("fără dovadă = never-proven", st.state === "never-proven");
check("eticheta spune neverificat", st.honestLabel.includes("neverificat"));
check("canClaim fail-closed", reg.canClaim("gbrain-link", NOW) === false);
check("capacitate necunoscută = null/false",
  reg.status("nu-exista", NOW) === null && reg.canClaim("nu-exista", NOW) === false);

// 2. Dovadă proaspătă = proven, se poate promite
check("record acceptat", reg.record("update-s20", {
  outcome: "pass", evidence: "hash instalat = hash publicat",
  source: "lord-pe-s20", at: NOW - 2 * H }) === true);
st = reg.status("update-s20", NOW)!;
check("dovadă de 2h = proven", st.state === "proven");
check("canClaim true", reg.canClaim("update-s20", NOW) === true);
check("eticheta poartă vârsta și sursa",
  st.honestLabel.includes("2h") && st.honestLabel.includes("lord-pe-s20"));

// 3. Dovadă veche = stale, promisiunea cade singură
st = reg.status("update-s20", NOW + 25 * H)!;
check("după fereastra de 24h = stale", st.state === "stale");
check("stale nu se promite", reg.canClaim("update-s20", NOW + 25 * H) === false);
check("eticheta stale avertizează", st.honestLabel.includes("nu mai promite"));

// 4. Fereastră proprie: voce RO rămâne proven 3 zile, stale la 8
reg.record("voce-ro", { outcome: "pass", evidence: "scor blind 7/7",
  source: "test-orb", at: NOW });
check("fereastră 7z: proven la +3z", reg.canClaim("voce-ro", NOW + 3 * 24 * H));
check("fereastră 7z: stale la +8z", !reg.canClaim("voce-ro", NOW + 8 * 24 * H));

// 5. Fail după pass proaspăt anulează promisiunea imediat
reg.record("update-s20", { outcome: "fail", evidence: "manifest 404",
  source: "cron-sync", at: NOW - H });
st = reg.status("update-s20", NOW)!;
check("fail recent = failing", st.state === "failing");
check("failing nu se promite", reg.canClaim("update-s20", NOW) === false);
check("eticheta arată cauza", st.honestLabel.includes("manifest 404"));

// 6. Pass nou după fail restabilește
reg.record("update-s20", { outcome: "pass", evidence: "manifest 200",
  source: "cron-sync", at: NOW - 30 * 60_000 });
check("pass după fail = proven din nou", reg.canClaim("update-s20", NOW));

// 7. Dovada din viitor nu dovedește nimic
const reg2 = new ProbeRegistry();
reg2.register({ id: "x", label: "X", claim: "x" });
reg2.record("x", { outcome: "pass", evidence: "din viitor",
  source: "ceas-gresit", at: NOW + 2 * H });
check("dovadă din viitor ignorată",
  reg2.status("x", NOW)!.state === "never-proven"
  && reg2.canClaim("x", NOW) === false);

// 8. Record fail-closed: necunoscut / dovadă goală refuzate
check("record pe necunoscut refuzat", reg.record("nu-exista", {
  outcome: "pass", evidence: "e", source: "s", at: NOW }) === false);
check("dovadă goală refuzată", reg.record("gbrain-link", {
  outcome: "pass", evidence: "  ", source: "s", at: NOW }) === false);
check("refuzurile n-au scris nimic",
  reg.status("gbrain-link", NOW)!.state === "never-proven");

// 9. Re-register păstrează istoricul, actualizează fereastra
reg.register({ id: "update-s20", label: "Update din app pe S20",
  claim: "v0.19 instalat din app, hash identic", freshWindowMs: H });
check("istoric păstrat, fereastră nouă aplicată",
  reg.status("update-s20", NOW)!.state === "proven"
  && reg.status("update-s20", NOW + 2 * H)!.state === "stale");

// 10. Summary: nepromisibilele separate, pentru atenție
const sum = reg.summary(NOW);
check("summary proven", sum.proven.map((s) => s.id).join() === "update-s20,voce-ro");
check("summary notPromisable", sum.notPromisable.map((s) => s.id).join() === "gbrain-link");

// 11. Serializare: restart fără pierderea dovezilor
const restored = ProbeRegistry.deserialize(reg.serialize());
check("după restart starea se păstrează",
  restored.canClaim("voce-ro", NOW)
  && restored.status("gbrain-link", NOW)!.state === "never-proven");
check("stare coruptă nu crapă",
  ProbeRegistry.deserialize("{nu-i json").summary(NOW).proven.length === 0);

// 12. Istoric mărginit la 20
const reg3 = new ProbeRegistry();
reg3.register({ id: "y", label: "Y", claim: "y" });
for (let i = 0; i < 30; i++)
  reg3.record("y", { outcome: "pass", evidence: `r${i}`, source: "s", at: NOW - i });
check("istoric mărginit", JSON.parse(reg3.serialize())[0].history.length === 20);

// 13. formatAge
check("formatAge", formatAge(30_000) === "sub un minut"
  && formatAge(5 * 60_000) === "5 min" && formatAge(3 * H) === "3h"
  && formatAge(72 * H) === "3z");

console.log(`\nprobe-registry: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
