import assert from "./assert-shim.ts";
import { hashInventar, repetaSecventa } from "../src/hands-rehearsal.ts";

let n = 0;
const v = (cond: unknown, mesaj: string) => { assert.ok(cond, mesaj); n++; };

const inventar = {
  elemente: [
    { id: "buton-start", eticheta: "Start", x: 10, y: 20 },
    { id: "buton-stop", eticheta: "Stop", x: 30, y: 40 },
    { id: "ascuns", eticheta: "Ascuns", vizibil: false },
  ],
};
const pasi = [{ tintaId: "buton-start" }, { tintaId: "buton-stop" }];
const hash = hashInventar(inventar);

// Hash determinist, independent de ordine; sensibil la schimbare de ecran.
v(hash === hashInventar({ elemente: [...inventar.elemente].reverse() }), "hash independent de ordine");
v(hash !== hashInventar({ elemente: inventar.elemente.slice(0, 2) }), "hash se schimbă cu ecranul");

// Fără aprobare: ținte numerotate, execuție nepermisă, nimic executat.
const fara = repetaSecventa({ inventar, pasi });
v(fara.stare === "asteapta-aprobare" && !fara.executiePermisa && fara.executat === false, "fără aprobare = așteaptă");
v(fara.pasiNumerotati.map((p) => p.numar).join() === "1,2", "pași numerotați");
v(fara.pasiNumerotati[0].eticheta === "Start", "eticheta țintei");

// Aprobare legată de hash corect: permis, dar repetiția nu execută.
const aprobat = repetaSecventa({ inventar, pasi, aprobare: { aprobata: true, hashInventar: hash } });
v(aprobat.stare === "aprobat" && aprobat.executiePermisa && aprobat.executat === false, "aprobat, dry-run");

// Ecran schimbat (hash așteptat diferit): oprire înainte de execuție.
const schimbat = repetaSecventa({
  inventar, pasi, hashAsteptat: "inv-00000000",
  aprobare: { aprobata: true, hashInventar: hash },
});
v(schimbat.stare === "oprit" && schimbat.motiv === "ecran-schimbat" && !schimbat.executiePermisa, "ecran schimbat = oprit");

// Aprobare pentru alt ecran: oprire.
const altEcran = repetaSecventa({ inventar, pasi, aprobare: { aprobata: true, hashInventar: "inv-ffffffff" } });
v(altEcran.stare === "oprit" && altEcran.motiv === "ecran-schimbat-dupa-aprobare", "aprobare alt ecran = oprit");

// Aprobare fără hash: invalidă, fail-closed.
const faraHash = repetaSecventa({ inventar, pasi, aprobare: { aprobata: true } });
v(faraHash.stare === "asteapta-aprobare" && !faraHash.executiePermisa, "aprobare fără hash = respinsă");

// Țintă lipsă / invizibilă / secvență goală / inventar gol / id duplicat.
v(repetaSecventa({ inventar, pasi: [{ tintaId: "nu-exista" }] }).stare === "oprit", "țintă lipsă = oprit");
v(repetaSecventa({ inventar, pasi: [{ tintaId: "ascuns" }] }).stare === "oprit", "țintă invizibilă = oprit");
v(repetaSecventa({ inventar, pasi: [] }).stare === "oprit", "secvență goală = oprit");
v(repetaSecventa({ inventar: { elemente: [] }, pasi }).stare === "oprit", "inventar gol = oprit");
v(repetaSecventa({
  inventar: { elemente: [{ id: "a", eticheta: "A" }, { id: "a", eticheta: "B" }] },
  pasi: [{ tintaId: "a" }],
}).stare === "oprit", "id duplicat = oprit");

console.log(`OK hands-rehearsal: ${n} verificări`);
