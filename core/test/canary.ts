import assert from "./assert-shim.ts";
import { ingheataSuita, comparaCanar } from "../src/canary.ts";

let n = 0;
const ok = (cond: unknown, mesaj: string) => { assert.ok(cond, mesaj); n++; };
const egal = (a: unknown, b: unknown, mesaj: string) => { assert.equal(a, b, mesaj); n++; };

const ACUM = 1_767_225_600_000;
const suita = ingheataSuita("memorie", "v1", [
  { id: "a", titlu: "Recall de bază" },
  { id: "b", titlu: "Recall greu", greutate: 3 },
  { id: "c", titlu: "Uitarea" },
], ACUM);

egal(suita.inghetataLa, ACUM, "timp injectat păstrat");
ok(Object.isFrozen(suita) && Object.isFrozen(suita.cazuri), "suita e înghețată");
assert.throws(() => ingheataSuita("x", "v1", [], ACUM), /niciun caz/); n++;
assert.throws(() => ingheataSuita("x", "v1", [
  { id: "a", titlu: "A" }, { id: "a", titlu: "A2" },
], ACUM), /duplicat/); n++;
assert.throws(() => ingheataSuita("x", "v1", [{ id: "a", titlu: "A", greutate: 0 }], ACUM), /greutate/); n++;

const curent = [
  { id: "a", trecut: true }, { id: "b", trecut: false }, { id: "c", trecut: true },
];
// Candidat mai bun, fără regresie → permisă, scoruri față în față.
const bun = comparaCanar(suita, curent, [
  { id: "a", trecut: true }, { id: "b", trecut: true }, { id: "c", trecut: true },
], ACUM);
egal(bun.promovare, "permisă", "fără regresie = permisă");
egal(bun.scorCurent, 0.4, "scor curent ponderat 2/5");
egal(bun.scorCandidat, 1, "scor candidat 5/5");
ok(bun.cazuri.find((c) => c.id === "b")?.imbunatatire, "b marcat îmbunătățire");

// Regresie → blocată, chiar dacă scorul total crește.
const regresie = comparaCanar(suita, curent, [
  { id: "a", trecut: false }, { id: "b", trecut: true }, { id: "c", trecut: true },
], ACUM);
egal(regresie.promovare, "blocată", "regresia blochează");
assert.deepEqual(regresie.regresii, ["a"]); n++;
ok(regresie.scorCandidat > regresie.scorCurent, "scorul crește, tot blocată");

// Caz lipsă la candidat → blocat (fail-closed).
const lipsa = comparaCanar(suita, curent, [
  { id: "a", trecut: true }, { id: "b", trecut: true },
], ACUM);
egal(lipsa.promovare, "blocată", "caz lipsă = blocat");
assert.deepEqual(lipsa.lipsaCandidat, ["c"]); n++;
egal(lipsa.cazuri.find((c) => c.id === "c")?.candidat, "lipsă", "stare lipsă afișată");

// Caz lipsă la curent → tot blocat (nu comparăm pe orb).
const lipsaCurent = comparaCanar(suita, [{ id: "a", trecut: true }], [
  { id: "a", trecut: true }, { id: "b", trecut: true }, { id: "c", trecut: true },
], ACUM);
egal(lipsaCurent.promovare, "blocată", "lipsă la curent = blocat");

// Id necunoscut / duplicat → blocat.
const strain = comparaCanar(suita, curent, [
  { id: "a", trecut: true }, { id: "b", trecut: true },
  { id: "c", trecut: true }, { id: "z", trecut: true },
], ACUM);
egal(strain.promovare, "blocată", "id din afara suitei = blocat");
assert.deepEqual(strain.necunoscute, ["z"]); n++;
const duplicat = comparaCanar(suita, curent, [
  { id: "a", trecut: true }, { id: "a", trecut: true },
  { id: "b", trecut: true }, { id: "c", trecut: true },
], ACUM);
egal(duplicat.promovare, "blocată", "duplicat = blocat");

// Egalitate perfectă → permisă (nicio regresie).
const egalitate = comparaCanar(suita, curent, curent, ACUM);
egal(egalitate.promovare, "permisă", "egalitate fără regresie = permisă");
egal(egalitate.verificatLa, ACUM, "timp injectat în verdict");

console.log(`OK canary: ${n} verificări`);
