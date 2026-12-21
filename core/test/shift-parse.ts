import { parseazaTure, confirma, formateazaMinute } from "../src/shift-parse.ts";

let n = 0;
function assert(cond: boolean, mesaj: string): void {
  n += 1;
  if (!cond) throw new Error(`EȘEC: ${mesaj}`);
}

// 2026-12-21 e luni (verificat: 21 dec 2026 cade luni)
const OPT = { luniReferintaISO: "2026-12-21" };

const r = parseazaTure([
  "Luni 06:00-14:00",
  "Marți 14:00-22:00",
  "Miercuri 22:00-06:00",
  "Joi liber",
  "Vineri 06:00–14:00",
].join("\n"), OPT);
assert(r.ture.length === 5, "5 ture parsate");
assert(!r.ambiguu && r.intrebari.length === 0, "fără ambiguități");
assert(r.necesitaConfirmare && r.aplicat === false, "confirmare necesară, nimic aplicat");
assert(r.ture[0].dataISO === "2026-12-21" && r.ture[0].inceputMin === 360, "luni 06:00 corect");
assert(r.ture[3].tip === "liber", "joi liber");
const noapte = r.ture[2];
assert(noapte.pesteMiezulNoptii && noapte.sfarsitMin === 1440 + 360, "tura de noapte peste miezul nopții");

// Ferestre: zi -> trezire 05:00, liniște 21:00 (ziua dinainte)–05:00
const trezireLuni = r.ferestreTrezire.find((f) => f.dataISO === "2026-12-21")!;
assert(trezireLuni.deLaMin === 300 && trezireLuni.panaLaMin === 360, "trezire 05:00-06:00");
const linisteLuni = r.ferestreLiniste.find((f) => f.dataISO === "2026-12-21")!;
assert(linisteLuni.deLaMin === 300 - 480 && linisteLuni.panaLaMin === 300, "liniște 8h înainte de trezire");
assert(linisteLuni.deLaEticheta.includes("ziua dinainte"), "etichetă ziua dinainte");
// Noapte -> liniște după tură (07:00–15:00 ziua următoare)
const linisteNoapte = r.ferestreLiniste.find((f) => f.dataISO === "2026-12-23")!;
assert(linisteNoapte.deLaMin === 1440 + 420 && linisteNoapte.panaLaMin === 1440 + 420 + 480, "liniște după tura de noapte");
assert(r.ferestreLiniste.length === 4 && r.ferestreTrezire.length === 4, "ziua liberă fără ferestre");

// Date explicite + diacritice lipsă
const r2 = parseazaTure("2026-12-24 06:00-14:00\nsambata liber\n25.12.2026 liber", OPT);
assert(r2.ture.length === 3 && !r2.ambiguu, "date ISO/EU + zi fără diacritice");
assert(r2.ture[2].dataISO === "2026-12-26", "sâmbătă = 26 dec (sortat după dată)");

// Ambiguu = întreabă, nu ghicește
const vag = parseazaTure("Luni dimineață\nMarți 6-14\nMiercuri 06:00", OPT);
assert(vag.ambiguu && vag.intrebari.length === 3, "3 ambiguități întrebate");
assert(vag.ture.length === 0, "nimic ghicit din vag");
assert(!confirma(vag, true).aplicat, "ambiguu nu se confirmă nici cu da");

// Conflicte și erori OCR
const conflict = parseazaTure("Luni 06:00-14:00\nLuni 14:00-22:00", OPT);
assert(conflict.ambiguu && conflict.ture.length === 1, "conflict aceeași zi întrebat");
const duplicat = parseazaTure("Luni 06:00-14:00\nLuni 06:00-14:00", OPT);
assert(!duplicat.ambiguu && duplicat.ture.length === 1, "duplicat identic deduplicat");
assert(parseazaTure("Luni 25:00-26:00", OPT).ambiguu, "oră imposibilă întrebată");
assert(parseazaTure("2026-02-30 06:00-14:00", OPT).ambiguu, "dată inexistentă întrebată");
assert(parseazaTure("Marți 2026-12-21 06:00-14:00", OPT).ambiguu, "zi≠dată întrebat");
assert(parseazaTure("Luni 06:00-06:00", OPT).ambiguu, "început=sfârșit întrebat");
assert(parseazaTure("Luni 00:00-20:00", OPT).ambiguu, "tură >16h întrebată");
assert(parseazaTure("06:00-14:00", OPT).ambiguu, "fără zi întrebat");
assert(parseazaTure("24.12 liber", OPT).ambiguu, "dată fără an întrebată");
assert(parseazaTure("rotație 2-2-3 săptămâna asta", OPT).ambiguu, "rotație vagă întrebată");

// Fail-closed intrări
assert(parseazaTure("", OPT).ambiguu, "text gol ambiguu");
assert(parseazaTure(null, OPT).ambiguu, "null ambiguu");
assert(parseazaTure("Luni 06:00-14:00", { luniReferintaISO: "nu-e-data" }).ambiguu, "referință invalidă");
assert(parseazaTure("Luni 06:00-14:00", { ...OPT, somnMin: 5000 }).ambiguu, "somn absurd refuzat");

// Confirmare: doar explicit + neambiguu
assert(!confirma(r, false).aplicat, "fără confirmare explicită nu se aplică");
assert(confirma(r, true).aplicat, "confirmare explicită aplică");

// Formatare minute
assert(formateazaMinute(360) === "06:00", "format 06:00");
assert(formateazaMinute(-60).includes("ziua dinainte"), "format negativ");
assert(formateazaMinute(1500).includes("ziua următoare"), "format peste miezul nopții");

console.log(`shift-parse: ${n}/${n} teste trecute`);
