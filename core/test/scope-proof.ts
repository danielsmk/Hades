import { construieșteManifest, dovedeșteScop } from "../src/scope-proof.ts";
let trecute = 0, total = 0;
const verifică = (nume: string, cond: boolean) => { total++; if (cond) trecute++; else console.error(`✗ ${nume}`); };
const aruncă = (nume: string, fn: () => unknown) => { try { fn(); verifică(nume, false); } catch { verifică(nume, true); } };

const înainte = construieșteManifest([
  { cale: "lot-a/src/a.ts", conținut: "vechi" },
  { cale: "lot-a/src/b.ts", conținut: "neschimbat" },
  { cale: "altundeva/c.ts", conținut: "x" },
]);
verifică("manifest cu hash+bytes", înainte[0].hash.length === 64 && (înainte[0].bytes ?? 0) > 0);

// Totul în scop + afirmații adevărate = verde
const dupăOk = construieșteManifest([
  { cale: "lot-a/src/a.ts", conținut: "nou" },
  { cale: "lot-a/src/b.ts", conținut: "neschimbat" },
  { cale: "altundeva/c.ts", conținut: "x" },
  { cale: "lot-a/test/a.ts", conținut: "test" },
]);
const verde = dovedeșteScop({
  scopPermis: ["lot-a"], înainte, după: dupăOk,
  evenimente: [], afirmații: { zeroMesaje: true, zeroCloud: true, zeroJoburi: true },
});
verifică("verde când totul e în scop", verde.ok && verde.culoare === "verde");
verifică("modificate+adăugate detectate", verde.modificate.length === 1 && verde.adăugate.length === 1 && verde.neschimbate === 2);
verifică("afirmații zero adevărate din evenimente", verde.afirmații.every((a) => a.adevărat === true));

// Atingere în afara scopului = roșu
const dupăRău = construieșteManifest([
  { cale: "lot-a/src/a.ts", conținut: "vechi" },
  { cale: "lot-a/src/b.ts", conținut: "neschimbat" },
  { cale: "altundeva/c.ts", conținut: "SCHIMBAT" },
]);
const roșu = dovedeșteScop({ scopPermis: ["lot-a"], înainte, după: dupăRău, evenimente: [] });
verifică("în afara scopului = roșu", !roșu.ok && roșu.culoare === "roșu" && roșu.atinseÎnAfaraScopului[0] === "altundeva/c.ts");

// Ștergere în afara scopului = tot roșu
const dupăȘters = construieșteManifest([{ cale: "lot-a/src/a.ts", conținut: "vechi" }, { cale: "lot-a/src/b.ts", conținut: "neschimbat" }]);
verifică("ștergere în afara scopului = roșu",
  dovedeșteScop({ scopPermis: ["lot-a"], înainte, după: dupăȘters, evenimente: [] }).șterse.length === 1);

// Afirmație falsă: a existat un mesaj extern
const fals = dovedeșteScop({
  scopPermis: ["lot-a"], înainte, după: dupăOk,
  evenimente: [{ fel: "mesaj-extern", detaliu: "către cineva" }],
  afirmații: { zeroMesaje: true },
});
verifică("zero mesaje fals = roșu", !fals.ok && fals.afirmații[0].adevărat === false && fals.afirmații[0].evenimenteGăsite === 1);

// Fără evenimente furnizate: neverificabil = roșu (fail-closed, nu verde pe încredere)
const neverificabil = dovedeșteScop({
  scopPermis: ["lot-a"], înainte, după: dupăOk, afirmații: { zeroCloud: true },
});
verifică("afirmație neverificabilă = roșu", !neverificabil.ok && neverificabil.afirmații[0].adevărat === null);

aruncă("scop gol refuzat", () => dovedeșteScop({ scopPermis: [], înainte, după: dupăOk }));
aruncă("cale cu .. refuzată", () => construieșteManifest([{ cale: "../evadare.ts", conținut: "x" }]));
aruncă("manifest fără conținut/hash refuzat", () => construieșteManifest([{ cale: "a.ts" }]));

console.log(`scope-proof: ${trecute}/${total}`);
if (trecute !== total) process.exit(1);
