import assert from "./assert-shim.ts";
import { genereazaChangelog } from "../src/changelog.ts";

let n = 0;
const ok = (cond: unknown, mesaj: string) => { assert.ok(cond, mesaj); n++; };
const egal = (a: unknown, b: unknown, mesaj: string) => { assert.equal(a, b, mesaj); n++; };

const ACUM = Date.UTC(2026, 11, 21);

const bun = genereazaChangelog([
  {
    titlu: "Memorie: recall mai bun",
    problema: "Căutarea rata cazuri vechi",
    teste: { trecute: 833, totale: 833 },
    hash: "abc1234",
    netestat: ["voce română pe device"],
    agent: "Bo",
  },
  {
    titlu: "Gate mai strict",
    problema: "Patch-urile treceau fără teste",
    teste: ["gate-trecut", "gate-picat"],
    hash: "def5678",
  },
], { acum: ACUM, versiune: "v0.25" });

egal(bun.publicareAutomata, false, "nimic publicat automat");
egal(bun.aprobareNecesara, true, "aprobarea omului mereu necesară");
egal(bun.gataDePublicare, true, "manifeste complete = gata de publicare (după aprobare)");
ok(bun.text.includes("## v0.25 — 2026-12-21"), "antet cu versiune și dată injectată");
ok(bun.text.includes("833/833 teste trecute"), "teste cu numere");
ok(bun.text.includes("2 teste rulate: gate-trecut, gate-picat"), "teste ca listă");
ok(bun.text.includes("Netestat: voce română pe device"), "netestatul declarat");
ok(bun.text.includes("`abc1234`"), "hash afișat");
ok(bun.text.includes("ciornă") || bun.text.includes("Ciornă"), "marcat ciornă");
egal(bun.generatLa, ACUM, "timp injectat");

// Manifest incomplet → marcat, nu gata de publicare.
const incomplet = genereazaChangelog([{ titlu: "Doar titlu" }], { acum: ACUM });
egal(incomplet.gataDePublicare, false, "incomplet = nu e gata");
egal(incomplet.intrari[0].completa, false, "intrare marcată incompletă");
assert.deepEqual(incomplet.intrari[0].lipsuri, ["problemă", "hash", "teste"]); n++;
ok(incomplet.text.includes("⚠ Incomplet"), "lipsurile vizibile în text");
ok(incomplet.text.includes("netestat"), "lipsa testelor spusă cinstit");

// Teste picate → spuse, nu ascunse.
const picate = genereazaChangelog([{
  titlu: "X", problema: "Y", hash: "h1", teste: { trecute: 9, totale: 11 },
}], { acum: ACUM });
ok(picate.text.includes("9/11 teste trecute — 2 picate"), "testele picate raportate");

// Numere invalide → incomplet.
const invalide = genereazaChangelog([{
  titlu: "X", problema: "Y", hash: "h1", teste: { trecute: 12, totale: 11 },
}], { acum: ACUM });
egal(invalide.gataDePublicare, false, "numere imposibile = nu e gata");

// Listă goală → text cinstit, nu e gata.
const gol = genereazaChangelog([], { acum: ACUM });
ok(gol.text.includes("Nicio schimbare"), "listă goală spusă cinstit");
egal(gol.gataDePublicare, false, "gol = nu e gata de publicare");
egal(gol.aprobareNecesara, true, "aprobare necesară și la gol");

// Injecție markdown neutralizată: titlul nu poate crea anteturi noi.
const injectie = genereazaChangelog([{
  titlu: "## Titlu fals\n- punct fals",
  problema: "p", hash: "h", teste: { trecute: 1, totale: 1 },
}], { acum: ACUM });
ok(!injectie.text.includes("\n## Titlu fals"), "titlul injectat nu devine antet");
ok(!injectie.intrari[0].titlu.includes("\n"), "titlul e o singură linie");

// netestat: true = nimic testat.
const netestat = genereazaChangelog([{
  titlu: "X", problema: "Y", hash: "h", teste: ["a"], netestat: true,
}], { acum: ACUM });
ok(netestat.text.includes("nimic testat încă"), "netestat total declarat");

console.log(`OK changelog: ${n} verificări`);
