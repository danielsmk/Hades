import { emiteGrantAgentipedia, autorizeazaAcces, verificaBind, SCOPE_PERMISE } from "../src/agentipedia-grant.ts";
import { revocaGrant } from "../src/expiring-grant.ts";

let ok = 0, failed = 0;
const check = (name: string, cond: boolean) => { if (cond) ok++; else { failed++; console.log("FAIL", name); } };
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const P = "principal-1", T = "csrf-token-abc123";
const base = { principal: P, scope: [SCOPE_PERMISE[0]], ttlMs: 60_000, maxFolosiri: 5, acumMs: 1000, csrfToken: T, csrfAsteptat: T };

check("scope allowlist exact", eq(SCOPE_PERMISE, ["agentipedia:read-only", "agentipedia:read-only:recall", "agentipedia:read-only:search"]));

// --- emitere: refuzuri
const r1 = emiteGrantAgentipedia({ ...base, principal: "" });
check("principal gol", r1.emis === false && r1.cod === "principal-lipsa");
const r2 = emiteGrantAgentipedia({ ...base, principal: "   \t " });
check("principal spatii", r2.emis === false && r2.cod === "principal-lipsa");
const r3 = emiteGrantAgentipedia({ ...base, csrfToken: "" });
check("csrf gol", r3.emis === false && r3.cod === "csrf-invalid");
const r4 = emiteGrantAgentipedia({ ...base, csrfAsteptat: undefined as any });
check("csrf asteptat lipsa", r4.emis === false && r4.cod === "csrf-invalid");
const r5 = emiteGrantAgentipedia({ ...base, csrfToken: T + "x" });
check("csrf prefix mai lung", r5.emis === false && r5.cod === "csrf-invalid");
const r6 = emiteGrantAgentipedia({ ...base, csrfToken: T.slice(0, -1) });
check("csrf prefix mai scurt", r6.emis === false && r6.cod === "csrf-invalid");
for (const s of ["", "agentipedia:write", "AGENTIPEDIA:READ-ONLY", " agentipedia:read-only", "agentipedia:read-only ", "agentipedia:read-only:*", "agentipedia:read-only/", "agentipedia:read-only:read", "agentipedia:read-only\u200b", "agentipedia:read\u2013only", "agеntipedia:read-only"]) {
  const r = emiteGrantAgentipedia({ ...base, scope: [s] });
  check("scope refuz " + JSON.stringify(s), r.emis === false && r.cod === "scope-nepermis");
}
for (const t of [0, -1, 3_600_001, NaN, Infinity, -Infinity]) {
  const r = emiteGrantAgentipedia({ ...base, ttlMs: t });
  check("ttl refuz " + String(t), r.emis === false && r.cod === "ttl-nepermis");
}
for (const m of [0, -1, 1.5, 51, NaN, Infinity, 2.0000001]) {
  const r = emiteGrantAgentipedia({ ...base, maxFolosiri: m });
  check("folosiri refuz " + String(m), r.emis === false && r.cod === "folosiri-nepermise");
}
for (const a of [NaN, Infinity, -Infinity]) {
  const r = emiteGrantAgentipedia({ ...base, acumMs: a });
  check("acum refuz " + String(a), r.emis === false && r.cod === "timp-nevalid");
}

// --- emitere: granite permise
const eTtl = emiteGrantAgentipedia({ ...base, ttlMs: 3_600_000 });
check("ttl=3600000 permis", eTtl.emis === true && typeof (eTtl as any).grant === "object");
const eMax = emiteGrantAgentipedia({ ...base, maxFolosiri: 50 });
check("maxFolosiri=50 permis", eMax.emis === true);
const eMin = emiteGrantAgentipedia({ ...base, ttlMs: 1, maxFolosiri: 1 });
check("ttl=1,max=1 permis", eMin.emis === true);
const eScope = emiteGrantAgentipedia({ ...base, scope: [SCOPE_PERMISE[1]] });
check("scope recall permis", eScope.emis === true);

// --- autorizare: ordine
const g = (emiteGrantAgentipedia({ ...base }) as any).grant as any;
const aTimp = autorizeazaAcces(g, "agentipedia:write", NaN);
check("ordine timp > scope", aTimp.permis === false && aTimp.cod === "timp-nevalid");
const aTimp2 = autorizeazaAcces(g, "agentipedia:write", Infinity);
check("ordine timp Infinity > scope", aTimp2.permis === false && aTimp2.cod === "timp-nevalid");
for (const s of ["agentipedia:write", "agentipedia:read", "agentipedia:read-only:*", "agentipedia:read-only:*", "agentipedia:read-only:recall:extra", "AGENTIPEDIA:READ-ONLY", " agentipedia:read-only", "agentipedia:read-only ", "agentipedia:read-only/", "agentipedia:read-only//recall", "agentipedia:read-only\u200b", "agentipedia:read\u2010only", "agentipedia:read–only", "agentipedia:read-only\u0430", ""]) {
  const r = autorizeazaAcces(g, s, 2000);
  check("scope refuz chiar in grant " + JSON.stringify(s), r.permis === false && r.cod === "scope-nepermis");
}
const gWrite = emiteGrantAgentipedia({ ...base, scope: "agentipedia:write" as any });
check("emitere scrie refuz", gWrite.emis === false);
const aScopAfara = autorizeazaAcces((eScope as any).grant, SCOPE_PERMISE[0], 2000);
check("recall nu permite read-only", aScopAfara.permis === false && aScopAfara.cod === "scope-in-afara-grantului" );

// --- autorizare: grant inactiv vs scope in afara grantului
const gDoarRecall = (emiteGrantAgentipedia({ ...base, scope: [SCOPE_PERMISE[1]], maxFolosiri: 1 }) as any).grant as any;
const u1 = autorizeazaAcces(gDoarRecall, SCOPE_PERMISE[1], 2000);
check("succes recall", u1.permis === true && u1.cod === "permis" && u1.folosiriRamase === 0);
const u2 = autorizeazaAcces(u1.grant, SCOPE_PERMISE[1], 2001);
check("epuizat refuz", u2.permis === false && u2.cod === "grant-inactiv");
const u3 = autorizeazaAcces(u1.grant, SCOPE_PERMISE[2], 2001);
check("epuizat > scope in afara grantului", u3.permis === false && u3.cod === "grant-inactiv");

const gExp = (emiteGrantAgentipedia({ ...base, ttlMs: 1000, acumMs: 5000 }) as any).grant as any;
const ex1 = autorizeazaAcces(gExp, SCOPE_PERMISE[0], 6000);
check("expirat exact 1000ms", ex1.permis === false && ex1.cod === "grant-inactiv");
const ex0 = autorizeazaAcces(gExp, SCOPE_PERMISE[0], 5999);
check("inca valid la 999ms", ex0.permis === true);
const ex2 = autorizeazaAcces(gExp, "agentipedia:write", 10_000);
check("expirat+scope nepermis => scope-nepermis", ex2.permis === false && ex2.cod === "scope-nepermis");

const gRev = (emiteGrantAgentipedia({ ...base }) as any).grant as any;
check("revocaGrant api", typeof revocaGrant === "function");
const gRevocat = revocaGrant(gRev);
const rv1 = autorizeazaAcces(gRevocat, SCOPE_PERMISE[0], 2000);
check("revocat refuz", rv1.permis === false && rv1.cod === "grant-inactiv");
const rv2 = autorizeazaAcces(gRevocat, SCOPE_PERMISE[2], 2000);
check("revocat > scope in afara", rv2.permis === false && rv2.cod === "grant-inactiv");
const rv3 = autorizeazaAcces(gRevocat, "agentipedia:write", 2000);
check("revocat+scope nepermis", rv3.permis === false && rv3.cod === "scope-nepermis");

// --- consum, imuabilitate, mutatie manuala
const gC = (emiteGrantAgentipedia({ ...base, maxFolosiri: 3 }) as any).grant as any;
const snap = JSON.stringify(gC);
const c1 = autorizeazaAcces(gC, SCOPE_PERMISE[0], 2000);
const c2 = autorizeazaAcces(c1.grant, SCOPE_PERMISE[0], 2000);
const c3 = autorizeazaAcces(c2.grant, SCOPE_PERMISE[0], 2000);
check("consum exact 1 per succes", c1.folosiriRamase === 2 && c2.folosiriRamase === 1 && c3.folosiriRamase === 0);
const c4 = autorizeazaAcces(c3.grant, SCOPE_PERMISE[0], 2000);
check("al 4-lea refuz", c4.permis === false && c4.cod === "grant-inactiv" && c4.folosiriRamase === 0);
check("refuz fara consum", c4.folosiriRamase === 0);
const gImm = (emiteGrantAgentipedia({ ...base, maxFolosiri: 2 }) as any).grant as any;
const s0 = JSON.stringify(gImm);
autorizeazaAcces(gImm, SCOPE_PERMISE[0], 2000);
check("original imuabil", JSON.stringify(gImm) === s0);
const gNeg = (emiteGrantAgentipedia({ ...base }) as any).grant as any;
gNeg.folosiriRamase = -5;
const neg = autorizeazaAcces(gNeg, SCOPE_PERMISE[0], 2000);
check("folosiriRamase negativ refuz", neg.permis === false && (neg.cod === "grant-inactiv" || neg.cod === "timp-nevalid"));
const gNegBig = (emiteGrantAgentipedia({ ...base }) as any).grant as any;
gNegBig.folosiriRamase = 9999;
check("grant mutat nu creste peste max", (() => { const r = autorizeazaAcces(gNegBig, SCOPE_PERMISE[0], 2000); return r.permis === false || r.folosiriRamase <= 9998; })());

// --- read-only permite recall/search
const gRo = (emiteGrantAgentipedia({ ...base, maxFolosiri: 10 }) as any).grant as any;
const ro1 = autorizeazaAcces(gRo, SCOPE_PERMISE[1], 2000);
const ro2 = autorizeazaAcces(ro1.grant, SCOPE_PERMISE[2], 2000);
const ro3 = autorizeazaAcces(ro2.grant, SCOPE_PERMISE[0], 2000);
check("read-only permite recall/search", ro1.permis === true && ro2.permis === true && ro3.permis === true && ro1.folosiriRamase === 9 && ro2.folosiriRamase === 8 && ro3.folosiriRamase === 7);

// --- verificaBind
check("bind undefined permis", verificaBind({}).permis === true);
check("bind {} permis", verificaBind({} as any).permis === true);
for (const h of ["127.0.0.1", "::1"]) {
  check("bind permis " + h, verificaBind({ host: h }).permis === true);
}
for (const h of ["0.0.0.0", "::", "[::]", "[::1]", "localhost", "100.64.0.1", "8.8.8.8", "2130706433", "0177.0.0.1", "127.0.0.01", "127.1", " 127.0.0.1", "127.0.0.1 ", "", "my-host", "127.0.0.1:8890", "::1:8890", "127.0.0.2", "::ffff:127.0.0.1"]) {
  const r = verificaBind({ host: h });
  check("bind refuz " + JSON.stringify(h), r.permis === false && r.cod === "bind-nepermis");
}

console.log(ok + " passed, " + failed + " failed");
process.exit(failed > 0 ? 1 : 0);
