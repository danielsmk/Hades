#!/usr/bin/env bun
/**
 * Held-out recall RO + proposal-first + tier/disclosure.
 * Baseline vechi = retrieverul simplu anterior (overlap de cuvinte >3 litere,
 * fără diacritice/stemming/sinonime), replicat aici pentru comparație cinstită
 * pe aceleași date și aceleași întrebări.
 */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore, extractHeuristic, detectContradiction } from "../src/memory.ts";

let passed = 0, failed = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${detail}`); }
}

const dir = mkdtempSync(join(tmpdir(), "meow-memory-test-"));
const store = new MemoryStore(dir);

// Seed prin propunere + aprobare directă la nivel de store (poarta e testată în smoke).
function seed(text: string, opts: Parameters<MemoryStore["propose"]>[0] = { text }) {
  const p = store.propose({ ...opts, text });
  const applied = store.applyProposal(p.id);
  if (!applied.ok) throw new Error(`seed eșuat: ${applied.detail}`);
  return p;
}

seed("Utilizatorul preferă cafeaua fără zahăr dimineața", { text: "", type: "preference", source: "lord", anchored: true });
seed("Laptopul lui Lord are RTX 4060 cu 8 GB VRAM și 64 GB RAM", { text: "", type: "fact", source: "lord" });
seed("Lord locuiește în Berlin, Germania", { text: "", type: "fact", source: "lord", anchored: true });
seed("Vocea Freya trebuie să fie calmă, lentă și contemplativă", { text: "", type: "constraint", source: "lord" });
seed("Bugetul lunar pentru servere este 50 euro", { text: "", type: "fact", source: "lord" });
seed("Utilizatorul folosește TypeScript și Bun pentru agenți", { text: "", type: "fact", source: "lord" });
seed("Câinele vecinului latră noaptea", { text: "", type: "fact", source: "observat" });
seed("Rețeta de sarmale a bunicii folosește varză murată", { text: "", type: "fact", source: "importat" });

// Held-out: întrebare → fragment așteptat în top-1.
const CASES: Array<[string, string]> = [
  ["cum îmi place cafeaua?", "cafeaua fără zahăr"],               // parafrază
  ["ce placa video are calculatorul meu", "RTX 4060"],            // sinonim calculator=laptop, fără diacritice
  ["unde locuiesc eu", "Berlin"],                                  // morfologie locuiesc/locuiește
  ["cum trebuie sa sune vocea agentului", "calmă, lentă"],         // fără diacritice + sinonim
  ["cati bani dau pe servere lunar", "50 euro"],                   // sinonim bani
  ["in ce limbaj scriu agentii", "TypeScript"],                    // parafrază
  ["ce prefer dimineata", "cafeaua"],                              // preferință
  ["cata memorie video are laptopul", "8 GB VRAM"],                // numeric
];

// Baseline vechi replicat: cuvinte >3, includes, scor brut, top-1.
function oldRecall(query: string): string {
  const words = query.toLowerCase().split(/[^a-z0-9ăâîșț]+/i).filter((w) => w.length > 3);
  const scored = store.all()
    .filter((r) => !r.superseded_by)
    .map((r) => ({
      text: r.text,
      score: words.reduce((s, w) => s + (r.text.toLowerCase().includes(w) ? 1 : 0), 0),
    }))
    .sort((a, b) => b.score - a.score);
  return scored[0] && scored[0].score > 0 ? scored[0].text : "";
}

let oldPass = 0, newPass = 0;
for (const [q, expected] of CASES) {
  if (oldRecall(q).includes(expected)) oldPass++;
  const hits = store.recall(q, "local", 5);
  if (hits[0]?.text.includes(expected)) newPass++;
  else console.log(`    recall ratat: „${q}” → ${hits[0]?.text ?? "(nimic)"}`);
}
console.log(`  held-out recall top-1: vechi ${oldPass}/${CASES.length} → nou ${newPass}/${CASES.length}`);
check("held-out: noul retriever bate baseline-ul vechi", newPass > oldPass, `${newPass} vs ${oldPass}`);
check("held-out: noul retriever ≥ 7/8", newPass >= 7, `${newPass}/8`);

// Dedup parafrază → propunere merge, nu amintire nouă.
const dup = store.propose({ text: "Utilizatorul preferă cafeaua fără zahăr dimineața", source: "test" });
check("dedup: parafrază identică = propunere merge", dup.kind === "merge", dup.kind);
const before = store.all().length;
store.applyProposal(dup.id);
check("dedup: merge nu creează duplicat, coroborează",
  store.all().length === before
  && store.all().some((r) => r.corroboration_count >= 1));

// Contradicție numerică → propunere conflict, câștigător propus, fără auto-rezolvare.
const contra = store.propose({ text: "Bugetul lunar pentru servere este 80 euro", source: "test" });
check("contradicție numerică: propunere conflict", contra.kind === "conflict", contra.kind);
check("contradicție: motivul numește valorile", /50|80/.test(contra.reason + (contra.conflict_reason ?? "")),
  contra.reason);
check("contradicție: existentul încă activ înainte de aprobare",
  store.all().some((r) => r.text.includes("50 euro") && !r.superseded_by));
store.applyProposal(contra.id);
check("contradicție aprobată: noul câștigă, vechiul superseded (păstrat)",
  store.all().some((r) => r.text.includes("80 euro") && !r.superseded_by)
  && store.all().some((r) => r.text.includes("50 euro") && r.superseded_by));

// Anchored bate confidence: conflict cu fapt ancorat → existentul recomandat.
const anchoredContra = store.propose({
  text: "Utilizatorul nu preferă cafeaua fără zahăr dimineața",
  source: "model", confidence: 0.99,
});
check("anchored: conflict detectat pe polaritate", anchoredContra.kind === "conflict", anchoredContra.kind);
check("anchored: câștigător propus = existentul, deși candidatul are confidence 0.99",
  anchoredContra.proposed_winner === "existing", anchoredContra.proposed_winner);
store.applyProposal(anchoredContra.id);
const cafea = store.recall("cum îmi place cafeaua?", "local", 5);
check("anchored: recall-ul rămâne faptul ancorat, nu negația",
  cafea[0]?.text.includes("preferă cafeaua") === true, cafea[0]?.text);

// Tier + disclosure gate.
const conf = store.propose({
  text: "Codul de la poartă este 4711", tier: "confidential", source: "lord", anchored: true,
});
store.applyProposal(conf.id);
const localHits = store.recall("care e codul de la poartă", "local", 5);
const cloudHits = store.recall("care e codul de la poartă", "cloud", 5);
check("tier: local vede confidential", localHits.some((h) => h.text.includes("4711")));
check("tier: cloud primește withheld, nu conținutul",
  cloudHits.some((h) => h.withheld) && !cloudHits.some((h) => h.text.includes("4711")));

const secret = store.propose({
  text: "Parola secretă este hunter2", tier: "secret", source: "lord", anchored: true,
});
store.applyProposal(secret.id);
const secretHits = store.recall("parola secretă", "local", 5);
check("secret: tombstone, conținutul nu apare nicăieri în recall",
  !secretHits.some((h) => h.text.includes("hunter2"))
  && !store.all().some((r) => r.text.includes("hunter2")));

// Euristică RO: negația înaintea pozitivului, ancorat la „ține minte”.
const h1 = extractHeuristic("ține minte că nu-mi place ceaiul verde");
check("euristică: „ține minte” ancorat, negația păstrată",
  h1.length === 1 && h1[0]!.anchored && h1[0]!.text.includes("nu-mi place"), JSON.stringify(h1));
const h2 = extractHeuristic("nu îmi place zgomotul dimineața");
check("euristică: negația bate pozitivul",
  h2.length === 1 && h2[0]!.text.includes("nu preferă"), JSON.stringify(h2));
check("euristică: small talk = niciun candidat", extractHeuristic("salut, ce faci?").length === 0);
check("euristică: întrebare despre preferință ≠ preferință",
  extractHeuristic("Ce prefer eu la linkuri? Amintește-ți din memorie").length === 0);

// Contradicție pură + health + manifest rebuildable.
check("detectContradiction: numeric pe subiect comun",
  detectContradiction("Bugetul lunar pentru servere este 50 euro",
    "Bugetul lunar pentru servere este 80 euro").contradiction);
const health = store.health();
check("health: scor 0–100 cu propuneri contorizate",
  health.overall >= 0 && health.overall <= 100 && health.total >= 8, JSON.stringify(health));
const manifest = store.rebuildManifest();
check("manifest: rebuildable din vault, count corect",
  manifest.count === store.all().length, `${manifest.count} vs ${store.all().length}`);

// Feedback Beta mișcă utilitatea.
const target = store.all().find((r) => r.text.includes("TypeScript"))!;
store.feedback(target.id, true);
store.feedback(target.id, true);
const after = store.all().find((r) => r.id === target.id)!;
check("beta: feedback util crește alpha", after.alpha === target.alpha + 2);

console.log(failed === 0
  ? `MEMORY PASS (${passed}/${passed + failed}) · held-out vechi ${oldPass}/${CASES.length} → nou ${newPass}/${CASES.length}`
  : `MEMORY FAIL (${passed} ok, ${failed} eșuate)`);
process.exit(failed === 0 ? 0 : 1);
