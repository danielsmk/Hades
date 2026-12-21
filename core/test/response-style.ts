import {
  stareInitiala, porneste, opreste, esteActiv, formateaza, etichetaStare,
  DURATA_IMPLICITA_MS, type RaspunsStructurat,
} from "../src/response-style.ts";

let n = 0;
function assert(cond: boolean, mesaj: string): void {
  n += 1;
  if (!cond) throw new Error(`EȘEC: ${mesaj}`);
}

const raspuns: RaspunsStructurat = {
  concluzie: "Totul integrat, nimic publicat.",
  cifraCheie: "60/61 fișiere, 0 regresii",
  pasUrmator: "publică v0.28 prin poartă",
  detaliu: "DETALIU-LUNG care nu trebuie să apară în cele 3 rânduri.",
};

// Oprit implicit: răspuns întreg, fără chip, fără pliere
const oprit = formateaza(stareInitiala(), raspuns, 1000);
assert(!oprit.modOboseala && oprit.chip === "", "oprit: fără chip");
assert(oprit.linii.length === 4 && oprit.detaliuPliat === null, "oprit: tot vizibil, nimic pliat");
assert(etichetaStare(stareInitiala(), 1000).includes("oprit"), "etichetă oprit");

// Pornire + expirare
const pornit = porneste(stareInitiala(), 1000);
assert(esteActiv(pornit, 1000), "activ la pornire");
assert(esteActiv(pornit, 1000 + DURATA_IMPLICITA_MS - 1), "activ înainte de expirare");
assert(!esteActiv(pornit, 1000 + DURATA_IMPLICITA_MS), "expirat la termen");
assert(!esteActiv(pornit, NaN), "timp invalid = inactiv, fail-closed");
assert(!porneste(stareInitiala(), NaN).activ, "pornire cu timp invalid refuzată");
assert(!porneste(stareInitiala(), 1000, 0).activ, "durată zero refuzată");
const prelungit = porneste(pornit, 5000);
assert(prelungit.pornitLaMs === 1000 && (prelungit.expiraLaMs ?? 0) > (pornit.expiraLaMs ?? 0),
  "re-pornirea prelungește, nu resetează startul");
assert(!esteActiv(opreste(), 1000), "oprire manuală");

// Format oboseală: max 3 linii, cifra exactă, detaliu pliat, nu în linii
const f = formateaza(pornit, raspuns, 2000);
assert(f.modOboseala && f.chip === "OBOSEALĂ", "chip oboseală");
assert(f.linii.length === 3, "exact 3 linii");
assert(f.linii[0] === raspuns.concluzie, "linia 1 = concluzia");
assert(f.linii[1] === "60/61 fișiere, 0 regresii", "linia 2 = cifra exactă");
assert(f.linii[2].startsWith("Pas: "), "linia 3 = pasul următor");
assert(!f.linii.join(" ").includes("DETALIU-LUNG"), "detaliul nu apare în linii");
assert(f.detaliuPliat === raspuns.detaliu && f.etichetaDetaliu === "Detalii (pliate)",
  "detaliul pliat, etichetat");

// Câmpuri lipsă: nu se inventează linii
const faraCifra = formateaza(pornit, { concluzie: "Gata.", pasUrmator: "dormi" }, 2000);
assert(faraCifra.linii.length === 2 && !faraCifra.linii.join(" ").match(/\d/),
  "fără cifră: nicio cifră inventată");
const gol = formateaza(pornit, { concluzie: "  " }, 2000);
assert(gol.linii.length === 0 && gol.detaliuPliat === null, "răspuns gol: zero linii, zero pliere");

// Cifra lungă nu se taie niciodată; concluzia lungă se taie cu …
const cifraLunga = "1234567890 ".repeat(30).trim();
const lung = formateaza(pornit, {
  concluzie: "x".repeat(300), cifraCheie: cifraLunga, pasUrmator: "y".repeat(300),
}, 2000);
assert(lung.linii[1] === cifraLunga, "cifra lungă păstrată exact");
assert(lung.linii[0].endsWith("…") && lung.linii[0].length <= 140, "concluzie tăiată la 140");
assert(lung.linii[2].endsWith("…"), "pas tăiat cu …");

// Expirat = format normal, chiar dacă starea spune activ
const expirat = formateaza(pornit, raspuns, 1000 + DURATA_IMPLICITA_MS + 1);
assert(!expirat.modOboseala && expirat.linii.length === 4, "expirat: înapoi la format normal");

// Eticheta cu timp rămas
assert(etichetaStare(pornit, 1000).includes("~4 h"), "etichetă ore rămase");
assert(etichetaStare(porneste(stareInitiala(), 0, 30 * 60000), 0).includes("~30 min"),
  "etichetă minute rămase");

console.log(`response-style: ${n}/${n} PASS`);
