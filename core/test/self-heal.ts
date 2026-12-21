import assert from "./assert-shim.ts";
import { creeazaAutoVindecare } from "../src/self-heal.ts";

let n = 0;
const v = (cond: unknown, mesaj: string) => { assert.ok(cond, mesaj); n++; };

let reporniri = 0;
let sanatos = true;
const ah = creeazaAutoVindecare(
  { serviciiPermise: ["core", "relay"] },
  {
    reporneste: async () => { reporniri++; return true; },
    verificaSanatate: async () => sanatos,
  },
);

// Prima cădere: o repornire + health check OK.
const r1 = await ah.gestioneazaCadere({ nume: "core", tip: "serviciu", la: 1000 });
v(r1.stare === "repornit-si-sanatos" && reporniri === 1, "prima cădere repornită o dată");

// A doua cădere: stop + decizie Lord, fără altă repornire.
const r2 = await ah.gestioneazaCadere({ nume: "core", tip: "serviciu", la: 2000 });
v(r2.stare === "oprit-decizie-lord" && r2.motiv === "a-doua-cadere" && reporniri === 1, "a doua cădere = stop");

// Tipuri nepermise respinse fără repornire.
for (const tip of ["job", "misiune", "mesaj", "altceva"]) {
  const r = await ah.gestioneazaCadere({ nume: "relay", tip, la: 3000 });
  v(r.stare === "respins", `tip ${tip} respins`);
}
v(reporniri === 1, "niciun tip nepermis repornit");

// În afara whitelist-ului: respins.
const r3 = await ah.gestioneazaCadere({ nume: "necunoscut", tip: "serviciu", la: 4000 });
v(r3.stare === "respins" && r3.motiv === "nu-e-in-whitelist", "whitelist respectat");

// Health check eșuat: stop + decizie Lord.
sanatos = false;
const r4 = await ah.gestioneazaCadere({ nume: "relay", tip: "serviciu", la: 5000 });
v(r4.stare === "oprit-decizie-lord" && r4.motiv === "health-check-esuat", "health eșuat = stop");
const r5 = await ah.gestioneazaCadere({ nume: "relay", tip: "serviciu", la: 6000 });
v(r5.stare === "oprit-decizie-lord" && reporniri === 2, "rămâne oprit, fără reîncercări");

// Reset doar cu aprobare Lord.
v(ah.reseteaza("core", { aprobatDeLord: false }) === false, "reset fără Lord refuzat");
v(ah.reseteaza("core", { aprobatDeLord: true }) === true, "reset cu Lord permis");
sanatos = true;
const r6 = await ah.gestioneazaCadere({ nume: "core", tip: "serviciu", la: 7000 });
v(r6.stare === "repornit-si-sanatos", "după reset repornește din nou o dată");

// Excepție în dependențe: fail-closed.
const ah2 = creeazaAutoVindecare(
  { serviciiPermise: ["x"] },
  { reporneste: async () => { throw new Error("boom"); }, verificaSanatate: async () => true },
);
const r7 = await ah2.gestioneazaCadere({ nume: "x", tip: "serviciu", la: 1 });
v(r7.stare === "respins", "excepție la restart = respins, buget nears (contract pi12)");

console.log(`OK self-heal: ${n} verificări`);
