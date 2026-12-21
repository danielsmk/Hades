import assert from "./assert-shim.ts";
import * as reg from "../src/feature-registry.ts";
import { RegistruShownTo } from "../src/shown-to.ts";
let n = 0; const check = (name: string, cond: boolean, extra = "") => { n++; assert.ok(cond, `${name} ${extra}`); console.log(`ok ${n} - ${name}`); };

// 1 feature-registry valideazaRegistru
const v = (reg as any).valideazaRegistru;
check("valideazaRegistru exportat", typeof v === "function");
if (typeof v === "function") {
  const real = v();
  check("FEATURES real ok, erori goale", real.ok === true && Array.isArray(real.erori) && real.erori.length === 0, JSON.stringify(real));
  const dup = v([
    { id: "a", titlu: "A", modul: "a.ts", cablare: "modul" },
    { id: "a", titlu: "B", modul: "a.ts", cablare: "necunoscut" },
    { id: " ", titlu: "", modul: "", cablare: "ui" },
  ]);
  check("duplicat id+modul+cablare necunoscuta => >=3 erori deterministe cu id", dup.ok === false && dup.erori.length >= 3 && dup.erori.some((e: string) => e.includes("a")), JSON.stringify(dup));
  const dup2 = v([
    { id: "a", titlu: "A", modul: "a.ts", cablare: "modul" },
    { id: "a", titlu: "B", modul: "a.ts", cablare: "necunoscut" },
    { id: " ", titlu: "", modul: "", cablare: "ui" },
  ]);
  check("erori deterministe (aceeasi ordine)", JSON.stringify(dup.erori) === JSON.stringify(dup2.erori));
}

// 2 shown-to ceas doar la acceptat
const H = "a".repeat(64), H2 = "b".repeat(64);
const r = new RegistruShownTo();
const baza = { factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "chat", hash: H };
check("aratare valida 800", r.arata({ ...baza, acumMs: 800 }).ok === true);
check("respins versiune 0 la 900", r.arata({ ...baza, versiune: 0, acumMs: 900 }).ok === false);
check("valid la 850 dupa refuz (ceas nemutat)", r.arata({ ...baza, factId: "f2", acumMs: 850 }).ok === true);
check("hash-conflict la 2000 respins", r.arata({ ...baza, hash: H2, acumMs: 2000 }).ok === false);
check("valid la 900 dupa conflict", r.arata({ ...baza, factId: "f3", acumMs: 900 }).ok === true);
const r2 = new RegistruShownTo({ maxIntrari: 1 });
check("capacitate: prima ok", r2.arata({ ...baza, acumMs: 100 }).ok === true);
check("capacitate: a doua respinsa la 5000", r2.arata({ ...baza, factId: "f9", acumMs: 5000 }).ok === false);
check("capacitate: re-aratare existenta la 200 ok (ceas nemutat de refuz)", r2.arata({ ...baza, acumMs: 200 }).ok === true);
console.log(`pi16-registry-shown: ${n}/${n}`);
