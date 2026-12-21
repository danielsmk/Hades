// Felia 2 (debate 2026-12-21): contract grant Agentipedia/Agentiverse, doar mock.
// Funcție de decizie pură — NU dovadă de securitate de transport:
// CSRF real + bind real se verifică la granița HTTP (felie ulterioară).
import {
  emiteGrantAgentipedia, autorizeazaAcces, verificaBind, SCOPE_PERMISE,
} from "../src/agentipedia-grant.ts";
import { revocaGrant } from "../src/expiring-grant.ts";

let passed = 0, failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log("  ok", name); }
  else { failed++; console.log("  FAIL", name); }
}
const T0 = 1_000_000;
const emitere = (over: Record<string, unknown> = {}) => emiteGrantAgentipedia({
  principal: "hades", scope: ["agentipedia:read-only"], ttlMs: 300_000,
  maxFolosiri: 3, acumMs: T0, csrfToken: "tok-formular", csrfAsteptat: "tok-formular",
  ...over,
} as never);

// Pozitiv: emitere + acces read-only exact și sub-scope recall/search
const e = emitere();
check("emitere valida", e.emis === true);
if (!e.emis) throw new Error("emiterea valida a picat");
let a = autorizeazaAcces(e.grant, "agentipedia:read-only", T0 + 1);
check("acces read-only permis + consuma 1", a.permis && a.folosiriRamase === 2 && a.cod === "permis");
a = autorizeazaAcces(a.grant, "agentipedia:read-only:recall", T0 + 2);
check("sub-scope recall permis", a.permis && a.folosiriRamase === 1);
check("allowlist exact 3 scope-uri", SCOPE_PERMISE.length === 3);

// Expirare la granita: expiraLaMs-1 permis, = si +1 refuz fara consum
const gExp = emitere({ maxFolosiri: 5 });
if (!gExp.emis) throw new Error("neasteptat");
check("expira-1 permis", autorizeazaAcces(gExp.grant, "agentipedia:read-only", T0 + 299_999).permis);
a = autorizeazaAcces(gExp.grant, "agentipedia:read-only", T0 + 300_000);
check("la expirare refuz, fara consum", !a.permis && a.cod === "grant-inactiv" && a.folosiriRamase === 5);
a = autorizeazaAcces(gExp.grant, "agentipedia:read-only", T0 + 300_001);
check("dupa expirare refuz, fara consum", !a.permis && a.folosiriRamase === 5);

// Scope nepermis: scriere refuzata chiar daca grantul o contine; prefix/case/wildcard
const gWrite = { ...e.grant, scope: ["agentipedia:read-only", "agentipedia:write"], folosiriRamase: 3 };
for (const s of ["agentipedia:write", "agentipedia:read-only-evil", "agentipedia:read",
  "Agentipedia:READ-ONLY", "agentipedia:read-only:", "agentipedia::read-only",
  "*", "", " agentipedia:read-only", "agentipedia:read-only "]) {
  a = autorizeazaAcces(gWrite, s, T0 + 1);
  check(`scope refuzat ${JSON.stringify(s)} fara consum`,
    !a.permis && a.cod === "scope-nepermis" && a.folosiriRamase === 3);
}
// Scope permis dar in afara grantului (grant doar recall, cer search / read-only larg)
const gRecall = emitere({ scope: ["agentipedia:read-only:recall"] });
if (!gRecall.emis) throw new Error("neasteptat");
a = autorizeazaAcces(gRecall.grant, "agentipedia:read-only:search", T0 + 1);
check("search in afara grantului recall", !a.permis && a.cod === "scope-in-afara-grantului" && a.folosiriRamase === 3);
a = autorizeazaAcces(gRecall.grant, "agentipedia:read-only", T0 + 1);
check("scope mai larg decat grantul refuzat", !a.permis && a.folosiriRamase === 3);

// Revocat, epuizat/reutilizare, timp nevalid — refuz fara consum
a = autorizeazaAcces(revocaGrant(e.grant), "agentipedia:read-only", T0 + 1);
check("revocat refuzat fara consum", !a.permis && a.cod === "grant-inactiv" && a.folosiriRamase === 3);
const g1 = emitere({ maxFolosiri: 1 });
if (!g1.emis) throw new Error("neasteptat");
const prima = autorizeazaAcces(g1.grant, "agentipedia:read-only", T0 + 1);
a = autorizeazaAcces(prima.grant, "agentipedia:read-only", T0 + 2);
check("reutilizare dupa epuizare refuzata", prima.permis && !a.permis && a.cod === "grant-inactiv");
a = autorizeazaAcces(e.grant, "agentipedia:read-only", Number.NaN);
check("acumMs NaN refuzat fara consum", !a.permis && a.cod === "timp-nevalid" && a.folosiriRamase === 3);

// Emitere: CSRF lipsa/gresit, plafoane, principal, scope scriere/duplicat
for (const [nume, over] of [
  ["CSRF lipsa", { csrfToken: "" }], ["CSRF gresit", { csrfToken: "altul" }],
  ["CSRF asteptat gol", { csrfToken: "", csrfAsteptat: "" }],
  ["TTL peste plafon 1h", { ttlMs: 3_600_001 }], ["TTL zero", { ttlMs: 0 }],
  ["maxFolosiri peste plafon 50", { maxFolosiri: 51 }], ["maxFolosiri zero", { maxFolosiri: 0 }],
  ["principal gol", { principal: "  " }],
  ["scope scriere la emitere", { scope: ["agentipedia:write"] }],
  ["scope duplicat", { scope: ["agentipedia:read-only", "agentipedia:read-only"] }],
  ["scope gol", { scope: [] }],
] as const) {
  const r = emitere(over);
  check(`emitere refuzata: ${nume}`, r.emis === false && typeof r.cod === "string" && r.cod.length > 0);
}

// Bind: doar localhost exact implicit; restul refuzat, fara auto-autorizare
check("bind implicit permis", verificaBind({}).permis);
check("bind 127.0.0.1 permis", verificaBind({ host: "127.0.0.1" }).permis);
check("bind ::1 permis", verificaBind({ host: "::1" }).permis);
for (const h of ["0.0.0.0", "::", "[::]", "100.64.0.1", "localhost",
  "0177.0.0.1", "2130706433", " 127.0.0.1", ""]) {
  const r = verificaBind({ host: h });
  check(`bind refuzat ${JSON.stringify(h)}`, !r.permis && r.cod === "bind-nepermis");
}

console.log(`agentipedia-grant: ${passed} trecute, ${failed} cazute`);
if (failed > 0) process.exit(1);
