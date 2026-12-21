import { readFileSync } from "node:fs";
import { RegistruShownTo } from "../src/shown-to.ts";

let pass = 0, fail = 0;
const check = (nume: string, cond: boolean) => {
  if (cond) { pass++; console.log("✓", nume); }
  else { fail++; console.log("✗", nume); }
};
const H1 = "a".repeat(64), H2 = "b".repeat(64), H3 = "c".repeat(64);

const r = new RegistruShownTo();
const a1 = r.arata({ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "chat", hash: H1, acumMs: 1000 });
check("arata ok, numar 1, chitanta null", a1.ok && a1.intrare.numarAratari === 1 && a1.intrare.chitantaId === null && !a1.dejaInregistrat);
const dup = r.arata({ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "chat", hash: H1, acumMs: 1000 });
check("duplicat identic idempotent, fara increment", dup.ok && dup.dejaInregistrat && dup.intrare.numarAratari === 1);
const re = r.arata({ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "chat", hash: H1, acumMs: 1500, chitantaId: "ch-1" });
check("re-aratare ulterioara incrementeaza + completeaza chitanta", re.ok && !re.dejaInregistrat && re.intrare.numarAratari === 2 && re.intrare.primaAratareMs === 1000 && re.intrare.ultimaAratareMs === 1500 && re.intrare.chitantaId === "ch-1");
const chConf = r.arata({ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "chat", hash: H1, acumMs: 1600, chitantaId: "ch-2" });
check("chitanta diferita pe aceeasi cheie respinsa", !chConf.ok && chConf.cod === "chitanta-conflict");
const hConf = r.arata({ factId: "f1", versiune: 1, destinatar: "Bob", suprafata: "chat", hash: H2, acumMs: 1700 });
check("hash diferit acelasi fact+versiune respins (alt destinatar)", !hConf.ok && hConf.cod === "hash-conflict");
check("conflictul nu a creat intrare pentru Bob", (() => { const c = r.cineAVazut("f1"); return c.ok && c.intrari.every((i) => i.destinatar !== "Bob"); })());
check("destinatar gol respins", (() => { const x = r.arata({ factId: "f1", versiune: 1, destinatar: "   ", suprafata: "chat", hash: H1, acumMs: 1800 }); return !x.ok && x.cod === "intrare-invalida"; })());
check("hash invalid respins", (() => { const x = r.arata({ factId: "f2", versiune: 1, destinatar: "Ana", suprafata: "chat", hash: "xyz", acumMs: 1800 }); return !x.ok && x.cod === "intrare-invalida"; })());
check("versiune 0 respinsa", (() => { const x = r.arata({ factId: "f2", versiune: 0, destinatar: "Ana", suprafata: "chat", hash: H1, acumMs: 1800 }); return !x.ok && x.cod === "intrare-invalida"; })());
check("ceas inapoi respins, nu clamp", (() => { const x = r.arata({ factId: "f2", versiune: 1, destinatar: "Ana", suprafata: "chat", hash: H1, acumMs: 500 }); return !x.ok && x.cod === "ceas-inapoi"; })());

// case distinct + suprafata distincta
check("ana (case diferit) intrare distincta", r.arata({ factId: "f1", versiune: 1, destinatar: "ana", suprafata: "chat", hash: H1, acumMs: 2000 }).ok);
check("aceeasi persoana alta suprafata = intrare noua", r.arata({ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "email", hash: H1, acumMs: 2100 }).ok);
const cine = r.cineAVazut("f1", 1);
check("cineAVazut v1: 3 intrari, cunoscut", cine.ok && cine.cunoscut && cine.intrari.length === 3);
const cineNec = r.cineAVazut("necunoscut");
check("cineAVazut fact necunoscut: cunoscut=false, gol", cineNec.ok && !cineNec.cunoscut && cineNec.intrari.length === 0);
check("cineAVazut factId invalid", (() => { const x = r.cineAVazut(""); return !x.ok && x.cod === "intrare-invalida"; })());

// versiune noua + regresie de livrare
check("Ana vede v2", r.arata({ factId: "f1", versiune: 2, destinatar: "Ana", suprafata: "chat", hash: H2, acumMs: 3000 }).ok);
check("Bob vede doar v1", r.arata({ factId: "f1", versiune: 1, destinatar: "Bob", suprafata: "chat", hash: H1, acumMs: 3100 }).ok);
check("regresie: Ana primeste v1 dupa v2 (alta suprafata)", r.arata({ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "push", hash: H1, acumMs: 3200 }).ok);
const av = r.aVazut("Ana", "f1");
check("aVazut Ana: max 2, ultima 1 (regresia nu e ascunsa)", av.ok && av.aVazut && av.versiuneMaxima === 2 && av.ultimaVersiune === 1 && av.ultimaAratareMs === 3200);
const avNu = r.aVazut("Carmen", "f1");
check("aVazut Carmen: false + null-uri", avNu.ok && !avNu.aVazut && avNu.versiuneMaxima === null && avNu.ultimaVersiune === null);
const exp = r.expusiLaVersiuneVeche("f1", 2);
check("expusi la v2: ana + Bob, nu Ana", exp.ok && exp.cunoscut && JSON.stringify(exp.expusi.map((e) => e.destinatar)) === JSON.stringify(["Bob", "ana"]));
check("expusi versiuneMaximaVazuta corecta", exp.ok && exp.expusi.every((e) => e.versiuneMaximaVazuta === 1));
const expNec = r.expusiLaVersiuneVeche("necunoscut", 2);
check("expusi fact necunoscut: cunoscut=false, gol", expNec.ok && !expNec.cunoscut && expNec.expusi.length === 0);
check("expusi versiuneCurenta invalida", (() => { const x = r.expusiLaVersiuneVeche("f1", 0); return !x.ok && x.cod === "intrare-invalida"; })());

// izolare copii returnate
if (cine.ok && cine.intrari[0]) (cine.intrari[0] as any).destinatar = "HACK";
const cine2 = r.cineAVazut("f1", 1);
check("mutarea intrarii returnate nu corupe registrul", cine2.ok && cine2.intrari.every((i) => i.destinatar !== "HACK"));

// capacitate fail-closed, fara evictie
const mic = new RegistruShownTo({ maxIntrari: 2 });
mic.arata({ factId: "g", versiune: 1, destinatar: "A", suprafata: "s", hash: H1, acumMs: 1 });
mic.arata({ factId: "g", versiune: 1, destinatar: "B", suprafata: "s", hash: H1, acumMs: 2 });
const peste = mic.arata({ factId: "g", versiune: 1, destinatar: "C", suprafata: "s", hash: H1, acumMs: 3 });
check("capacitate: cheie noua respinsa", !peste.ok && peste.cod === "capacitate");
check("capacitate: re-aratare existenta ok si plin", mic.arata({ factId: "g", versiune: 1, destinatar: "A", suprafata: "s", hash: H1, acumMs: 4 }).ok);
const micCine = mic.cineAVazut("g");
check("capacitate: nimic evacuat tacut", micCine.ok && micCine.intrari.length === 2);

// snapshot / restore
const snap = r.snapshot();
const rest = RegistruShownTo.restaureaza(snap);
check("restore ok", rest.ok);
if (rest.ok) {
  const c = rest.registru.cineAVazut("f1");
  check("restore pastreaza intrarile", c.ok && c.intrari.length === 6);
  const inapoi = rest.registru.arata({ factId: "f9", versiune: 1, destinatar: "Ana", suprafata: "chat", hash: H3, acumMs: 100 });
  check("restore pastreaza ceasul (inapoi respins)", !inapoi.ok && inapoi.cod === "ceas-inapoi");
}
check("snapshot corupt respins total", (() => { const x = RegistruShownTo.restaureaza("{nu-i json"); return !x.ok && x.cod === "snapshot-invalid"; })());
check("snapshot versiune necunoscuta respins", (() => { const x = RegistruShownTo.restaureaza(JSON.stringify({ versiune: 99, salvatLaMs: null, intrari: [] })); return !x.ok && x.cod === "snapshot-invalid"; })());
const partial = JSON.parse(snap); if (partial.intrari[0]) partial.intrari[0].hash = "invalid"; else partial.intrari.push({ factId: "x", versiune: 1, destinatar: "A", suprafata: "s", hash: "invalid", chitantaId: null, primaAratareMs: 1, ultimaAratareMs: 1, numarAratari: 1 }); partial.salvatLaMs = 99999;
check("snapshot partial corupt = fail-closed total, nu drop", (() => { const x = RegistruShownTo.restaureaza(JSON.stringify(partial)); return !x.ok && x.cod === "snapshot-invalid"; })());
const dupSnap = JSON.parse(snap); if (dupSnap.intrari[0]) dupSnap.intrari.push({ ...dupSnap.intrari[0] });
check("snapshot cu cheie duplicata respins", (() => { const x = RegistruShownTo.restaureaza(JSON.stringify(dupSnap)); return !x.ok && x.cod === "snapshot-invalid"; })());
const confSnap = JSON.parse(snap); if (confSnap.intrari[0]) confSnap.intrari.push({ ...confSnap.intrari[0], destinatar: "Zoe", hash: H3 });
check("snapshot cu hash-conflict respins", (() => { const x = RegistruShownTo.restaureaza(JSON.stringify(confSnap)); return !x.ok && x.cod === "snapshot-invalid"; })());
check("restore peste capacitate declarata = refuz, nu trunchiere", (() => { const x = RegistruShownTo.restaureaza(snap, { maxIntrari: 2 }); return !x.ok && x.cod === "capacitate"; })());
const gol = RegistruShownTo.restaureaza(new RegistruShownTo().snapshot());
check("restore registru gol ok", gol.ok);

// pure-fence textual
const src = readFileSync(new URL("../src/shown-to.ts", import.meta.url).pathname, "utf8");
for (const interzis of ["Date.now", "Math.random", "setTimeout", "setInterval", "fetch(", "node:fs", "process.env"]) {
  check(`pure-fence: fara ${interzis}`, !src.includes(interzis));
}
check("pure-fence: fara importuri", !/^\s*import\s/m.test(src));

console.log(`\nshown-to: ${pass} trecute, ${fail} picate`);
if (fail > 0) process.exit(1);
