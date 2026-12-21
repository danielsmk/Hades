import assert from "./assert-shim.ts";
import { verificaStergere, probaDinTexte } from "../src/forget-proof.ts";

let n = 0;
const ok = (cond: unknown, mesaj: string) => { assert.ok(cond, mesaj); n++; };
const egal = (a: unknown, b: unknown, mesaj: string) => { assert.equal(a, b, mesaj); n++; };

const ACUM = 1_767_225_600_000;
const absent = () => false;

// Absent peste tot → verde.
const verde = await verificaStergere({
  termen: "secret-vechi",
  probe: { vault: absent, index: absent, snapshot: absent, cache: absent },
  acum: ACUM,
});
egal(verde.verde, true, "absent peste tot = verde");
egal(verde.stare, "absent peste tot", "stare verde numită");
egal(verde.straturi.length, 4, "toate cele 4 straturi raportate");
egal(verde.verificatLa, ACUM, "timp injectat");

// Prezent într-un strat → roșu, copia vinovată numită.
const rosu = await verificaStergere({
  termen: "secret-vechi",
  probe: {
    vault: absent,
    index: probaDinTexte(["index: Secret-Vechi încă aici"]),
    snapshot: absent,
    cache: absent,
  },
  acum: ACUM,
});
egal(rosu.verde, false, "prezent în index = nu e verde");
egal(rosu.stare, "încă prezent", "stare roșie numită");
assert.deepEqual(rosu.vinovate, ["index"]); n++;
ok(rosu.straturi.find((s) => s.strat === "index")?.detaliu.includes("index semantic"), "vinovata numită în detaliu");

// Probă lipsă → ne-verificat, NU verde (fail-closed).
const lipsa = await verificaStergere({
  termen: "x",
  probe: { vault: absent, index: absent, snapshot: absent },
  acum: ACUM,
});
egal(lipsa.verde, false, "probă lipsă pe cache = nu e verde");
egal(lipsa.stare, "ne-verificat", "stare ne-verificat");
assert.deepEqual(lipsa.neverificate, ["cache"]); n++;

// Probă care aruncă → ne-verificat, cu motivul erorii.
const eroare = await verificaStergere({
  termen: "x",
  probe: {
    vault: absent, index: absent, snapshot: absent,
    cache: () => { throw new Error("cache inaccesibil"); },
  },
  acum: ACUM,
});
egal(eroare.verde, false, "eroare de probă = nu e verde");
ok(eroare.straturi.find((s) => s.strat === "cache")?.detaliu.includes("cache inaccesibil"), "eroarea raportată");

// Probă async + răspuns ne-boolean → ne-verificat.
const asyncOk = await verificaStergere({
  termen: "x",
  probe: {
    vault: async () => false, index: async () => false,
    snapshot: async () => false, cache: async () => false,
  },
  acum: ACUM,
});
egal(asyncOk.verde, true, "probe async acceptate");
const neBoolean = await verificaStergere({
  termen: "x",
  // @ts-expect-error testăm fail-closed la răspuns malformat
  probe: { vault: () => "poate", index: absent, snapshot: absent, cache: absent },
  acum: ACUM,
});
egal(neBoolean.verde, false, "răspuns ne-boolean = nu e verde");

// Termen gol → ne-verificat peste tot.
const gol = await verificaStergere({
  termen: "   ",
  probe: { vault: absent, index: absent, snapshot: absent, cache: absent },
  acum: ACUM,
});
egal(gol.verde, false, "termen gol = nu e verde");
egal(gol.neverificate.length, 4, "toate straturile ne-verificate la termen gol");

// Mai multe vinovate, toate numite.
const multi = await verificaStergere({
  termen: "x",
  probe: { vault: () => true, index: absent, snapshot: () => true, cache: absent },
  acum: ACUM,
});
assert.deepEqual(multi.vinovate, ["vault", "snapshot"]); n++;

console.log(`OK forget-proof: ${n} verificări`);
