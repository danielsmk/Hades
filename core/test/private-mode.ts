import { stareInitiala, activeaza, opreste, incearca, indicator, verificaExpirare, DURATA_IMPLICITA_MS } from "../src/private-mode.ts";

let n = 0;
function assert(cond: boolean, mesaj: string): void {
  n += 1;
  if (!cond) throw new Error(`EȘEC: ${mesaj}`);
}

const T0 = 1_000_000;

// Inactiv: învățarea e permisă
let r = incearca(stareInitiala(), "captura", T0);
assert(r.permis && r.chitanta === null, "inactiv permite captura");

// Activare implicită = o oră
const a = activeaza(stareInitiala(), T0);
assert(a.activat && a.stare.activ, "activare reușită");
assert(a.stare.expiraLaMs === T0 + DURATA_IMPLICITA_MS, "expirare la o oră");
assert(DURATA_IMPLICITA_MS === 3600000, "durata implicită e o oră");

// Toate cele trei tipuri blocate + numărate
let s = a.stare;
for (const tip of ["captura", "propunere", "jurnal", "captura"] as const) {
  const x = incearca(s, tip, T0 + 1000);
  assert(!x.permis, `${tip} blocat în mod privat`);
  s = x.stare;
}
assert(s.numaratori.capturiBlocate === 2, "2 capturi blocate numărate");
assert(s.numaratori.propuneriBlocate === 1 && s.numaratori.jurnaleBlocate === 1, "propunere+jurnal numărate");

// Indicator vizibil cu timp rămas; invizibil inactiv
const ind = indicator(s, T0 + 60000);
assert(ind.vizibil && ind.ramasMs === DURATA_IMPLICITA_MS - 60000, "indicator cu rămas corect");
assert(ind.eticheta.includes("Mod privat"), "indicator etichetat în română");
assert(!indicator(stareInitiala(), T0).vizibil, "indicator ascuns când e inactiv");

// Re-activare în timpul activ: refuz, fără prelungire tăcută
const re = activeaza(s, T0 + 2000);
assert(!re.activat && re.stare.expiraLaMs === T0 + DURATA_IMPLICITA_MS, "fără prelungire tăcută");

// Fail-closed: timp/durată invalidă
assert(!activeaza(stareInitiala(), NaN).activat, "timp NaN refuzat");
assert(!activeaza(stareInitiala(), T0, 0).activat, "durată 0 refuzată");
assert(!activeaza(stareInitiala(), T0, 48 * 3600000).activat, "durată peste maxim refuzată");
assert(!incearca(s, "altceva" as never, T0).permis, "tip necunoscut blocat");
assert(!incearca(s, "captura", NaN).permis, "timp invalid în mod privat = tot blocat");
assert(indicator(s, NaN).vizibil, "indicator vizibil la timp invalid (fail-closed)");

// Expirare automată exact la termen, cu chitanță doar numărători
const inainte = verificaExpirare(s, T0 + DURATA_IMPLICITA_MS - 1);
assert(inainte.stare.activ && inainte.chitanta === null, "încă activ cu 1ms înainte");
const exp = verificaExpirare(s, T0 + DURATA_IMPLICITA_MS);
assert(!exp.stare.activ && exp.chitanta !== null, "expirat automat la termen");
assert(exp.chitanta!.motiv === "expirat automat", "motiv expirare");
assert(exp.chitanta!.totalBlocate === 4, "chitanță: total 4 blocate");
assert(exp.chitanta!.durataMs === DURATA_IMPLICITA_MS, "chitanță: durată o oră");
assert(Object.keys(exp.chitanta!).every((k) => !/continut|text|mesaj/i.test(k)), "chitanța nu are câmp de conținut");

// După expirare, încercarea e permisă și aduce chitanța o dată
const dupa = incearca(s, "jurnal", T0 + DURATA_IMPLICITA_MS + 5000);
assert(dupa.permis && dupa.chitanta !== null && dupa.chitanta.totalBlocate === 4, "permis după expirare + chitanță");

// Oprire manuală
const op = opreste(s, T0 + 10 * 60000);
assert(!op.stare.activ && op.chitanta!.motiv === "oprit manual", "oprire manuală cu chitanță");
assert(op.chitanta!.durataMs === 600000, "durată manuală 10 min");
assert(opreste(stareInitiala(), T0).chitanta === null, "oprire când e inactiv: fără chitanță");
assert(opreste(s, NaN).stare.activ, "oprire cu timp invalid refuzată");

console.log(`private-mode: ${n}/${n} teste trecute`);
