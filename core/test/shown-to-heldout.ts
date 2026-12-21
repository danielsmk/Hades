
import { RegistruShownTo } from "../src/shown-to.ts";

let pass = 0, fail = 0;
const check = (nume: string, cond: boolean) => {
  if (cond) { pass++; console.log("✓", nume); }
  else { fail++; console.log("✗", nume); }
};

const h1 = "a".repeat(64);
const h2 = "b".repeat(64);
const h3 = "c".repeat(64);

const base = {
  factId: "f1",
  versiune: 1,
  destinatar: "Ana",
  suprafata: "chat",
  hash: h1,
  acumMs: 100,
};

// ---- validare de bază ----
{
  const r = new RegistruShownTo();
  const res = r.arata({ ...base });
  check("arata nou ok", res.ok === true);
  if (res.ok) {
    check("nou: dejaInregistrat false", res.dejaInregistrat === false);
    check("nou: prima==ultima==acum", res.intrare.primaAratareMs === 100 && res.intrare.ultimaAratareMs === 100);
    check("nou: numarAratari 1", res.intrare.numarAratari === 1);
    check("nou: chitantaId null implicit", res.intrare.chitantaId === null);
  }
}

// ---- limite de lungime string ----
{
  const r = new RegistruShownTo();
  const f256 = "x".repeat(256);
  const okRes = r.arata({ ...base, factId: f256, acumMs: 1 });
  check("factId lungime 256 acceptat", okRes.ok === true);
  const f257 = "x".repeat(257);
  const badRes = r.arata({ ...base, factId: f257, acumMs: 2 });
  check("factId lungime 257 respins", badRes.ok === false && badRes.cod === "intrare-invalida");
}

// ---- string doar spații ----
{
  const r = new RegistruShownTo();
  const res = r.arata({ ...base, destinatar: "   ", acumMs: 1 });
  check("destinatar doar spatii respins", res.ok === false && res.cod === "intrare-invalida");
}

// ---- potrivire exacta fara trim/case-fold ----
{
  const r = new RegistruShownTo();
  r.arata({ ...base, destinatar: "Ana", acumMs: 1 });
  const resAna = r.aVazut("Ana", "f1");
  const resana = r.aVazut("ana", "f1");
  const ressp = r.aVazut(" Ana", "f1");
  check("potrivire exacta Ana", resAna.ok === true && resAna.aVazut === true);
  check("ana != Ana", resana.ok === true && resana.aVazut === false);
  check("' Ana' != Ana", ressp.ok === true && ressp.aVazut === false);
}

// ---- versiune invalida ----
{
  const r = new RegistruShownTo();
  const r0 = r.arata({ ...base, versiune: 0, acumMs: 1 });
  const rneg = r.arata({ ...base, versiune: -1, acumMs: 2 });
  const rdec = r.arata({ ...base, versiune: 1.5, acumMs: 3 });
  const rbig = r.arata({ ...base, versiune: 1000000001, acumMs: 4 });
  const rmax = r.arata({ ...base, versiune: 1000000000, acumMs: 5 });
  check("versiune 0 respins", r0.ok === false && r0.cod === "intrare-invalida");
  check("versiune -1 respins", rneg.ok === false && rneg.cod === "intrare-invalida");
  check("versiune 1.5 respins", rdec.ok === false && rdec.cod === "intrare-invalida");
  check("versiune 1e9+1 respins", rbig.ok === false && rbig.cod === "intrare-invalida");
  check("versiune 1e9 acceptat", rmax.ok === true);
}

// ---- hash invalid ----
{
  const r = new RegistruShownTo();
  const bad1 = r.arata({ ...base, hash: "A".repeat(64), acumMs: 1 });
  const bad2 = r.arata({ ...base, hash: "a".repeat(63), acumMs: 2 });
  const bad3 = r.arata({ ...base, hash: "g".repeat(64), acumMs: 3 });
  check("hash uppercase respins", bad1.ok === false && bad1.cod === "intrare-invalida");
  check("hash 63 respins", bad2.ok === false && bad2.cod === "intrare-invalida");
  check("hash non-hex respins", bad3.ok === false && bad3.cod === "intrare-invalida");
}

// ---- chitantaId invalid ----
{
  const r = new RegistruShownTo();
  const res = r.arata({ ...base, chitantaId: "   ", acumMs: 1 });
  check("chitantaId doar spatii respins", res.ok === false && res.cod === "intrare-invalida");
  const res2 = r.arata({ ...base, chitantaId: "", acumMs: 2 });
  check("chitantaId gol respins", res2.ok === false && res2.cod === "intrare-invalida");
}

// ---- ceas invalid ----
{
  const r = new RegistruShownTo();
  const r1 = r.arata({ ...base, acumMs: -1 });
  const r2 = r.arata({ ...base, acumMs: Number.NaN });
  const r3 = r.arata({ ...base, acumMs: Number.POSITIVE_INFINITY });
  check("acumMs -1 respins", r1.ok === false && r1.cod === "intrare-invalida");
  check("acumMs NaN respins", r2.ok === false && r2.cod === "intrare-invalida");
  check("acumMs Inf respins", r3.ok === false && r3.cod === "intrare-invalida");
}

// ---- ceas inapoi ----
{
  const r = new RegistruShownTo();
  r.arata({ ...base, acumMs: 500 });
  const res = r.arata({ ...base, factId: "f2", acumMs: 499 });
  check("ceas inapoi respins", res.ok === false && res.cod === "ceas-inapoi");
  const after = r.cineAVazut("f2");
  check("ceas inapoi fara efect", after.ok === true && after.cunoscut === false);
}

// ---- ceas egalitate ----
{
  const r = new RegistruShownTo();
  const a = r.arata({ ...base, acumMs: 100 });
  const b = r.arata({ ...base, acumMs: 100 });
  check("ceas egal: prima ok", a.ok === true);
  check("ceas egal: dejaInregistrat true", b.ok === true && b.dejaInregistrat === true);
  const c = r.cineAVazut("f1");
  check("ceas egal: numarAratari neschimbat", c.ok === true && c.intrari[0].numarAratari === 1);
}

// ---- re-aratare creste numarAratari ----
{
  const r = new RegistruShownTo();
  r.arata({ ...base, acumMs: 100 });
  const b = r.arata({ ...base, acumMs: 200 });
  check("re-aratare dejaInregistrat false", b.ok === true && b.dejaInregistrat === false);
  if (b.ok) {
    check("re-aratare numarAratari 2", b.intrare.numarAratari === 2);
    check("re-aratare prima neschimbata", b.intrare.primaAratareMs === 100);
    check("re-aratare ultima 200", b.intrare.ultimaAratareMs === 200);
  }
}

// ---- hash conflict ----
{
  const r = new RegistruShownTo();
  r.arata({ ...base, acumMs: 100 });
  const res = r.arata({ ...base, destinatar: "Ion", suprafata: "email", hash: h2, acumMs: 200 });
  check("hash conflict respins", res.ok === false && res.cod === "hash-conflict");
  const c = r.cineAVazut("f1", 1);
  check("hash conflict fara efect", c.ok === true && c.intrari.length === 1);
}

// ---- chitanta conflict ----
{
  const r = new RegistruShownTo();
  r.arata({ ...base, chitantaId: "ch1", acumMs: 100 });
  const res = r.arata({ ...base, chitantaId: "ch2", acumMs: 200 });
  check("chitanta conflict respins", res.ok === false && res.cod === "chitanta-conflict");
  const c = r.cineAVazut("f1", 1);
  check("chitanta conflict fara efect", c.ok === true && c.intrari[0].chitantaId === "ch1" && c.intrari[0].numarAratari === 1);
}

// ---- chitanta completata la duplicat idempotent ----
{
  const r = new RegistruShownTo();
  r.arata({ ...base, acumMs: 100 });
  const res = r.arata({ ...base, chitantaId: "ch1", acumMs: 100 });
  check("completare chitanta ok", res.ok === true);
  if (res.ok) {
    check("completare: dejaInregistrat true", res.dejaInregistrat === true);
    check("completare: chitantaId setat", res.intrare.chitantaId === "ch1");
    check("completare: numarAratari neschimbat", res.intrare.numarAratari === 1);
  }
  const c = r.cineAVazut("f1", 1);
  check("completare persistenta", c.ok === true && c.intrari[0].chitantaId === "ch1");
}

// ---- capacitate exact la limita ----
{
  const r = new RegistruShownTo({ maxIntrari: 2 });
  const a = r.arata({ ...base, factId: "f1", acumMs: 1 });
  const b = r.arata({ ...base, factId: "f2", acumMs: 2 });
  check("capacitate 2: primele doua ok", a.ok === true && b.ok === true);
  const c = r.arata({ ...base, factId: "f3", acumMs: 3 });
  check("capacitate: a treia respinsa", c.ok === false && c.cod === "capacitate");
  const re = r.arata({ ...base, factId: "f1", acumMs: 4 });
  check("capacitate plina: re-aratare permisa", re.ok === true);
  if (re.ok) {
    check("capacitate plina: numarAratari crescut", re.intrare.numarAratari === 2);
  }
  const f3 = r.cineAVazut("f3");
  check("capacitate: f3 absent", f3.ok === true && f3.cunoscut === false);
}

// ---- copii returnate ----
{
  const r = new RegistruShownTo();
  const res = r.arata({ ...base, acumMs: 100 });
  if (res.ok) {
    res.intrare.hash = "z".repeat(64);
    res.intrare.numarAratari = 999;
  }
  const c = r.cineAVazut("f1");
  check("copie arata: registrul necorupt", c.ok === true && c.intrari[0].hash === h1 && c.intrari[0].numarAratari === 1);
  if (c.ok) {
    c.intrari[0].destinatar = "Hacked";
  }
  const c2 = r.cineAVazut("f1");
  check("copie cineAVazut: registrul necorupt", c2.ok === true && c2.intrari[0].destinatar === "Ana");
}

// ---- cineAVazut validare ----
{
  const r = new RegistruShownTo();
  const a = r.cineAVazut("");
  const b = r.cineAVazut("f1", 0);
  const c = r.cineAVazut("f1", 1.2);
  check("cineAVazut factId invalid", a.ok === false && a.cod === "intrare-invalida");
  check("cineAVazut versiune 0 invalid", b.ok === false && b.cod === "intrare-invalida");
  check("cineAVazut versiune 1.2 invalid", c.ok === false && c.cod === "intrare-invalida");
}

// ---- cineAVazut sortare si filtrare ----
{
  const r = new RegistruShownTo();
  r.arata({ ...base, destinatar: "Zoe", suprafata: "a", acumMs: 100 });
  r.arata({ ...base, destinatar: "Bob", suprafata: "b", acumMs: 300 });
  r.arata({ ...base, destinatar: "Ana", suprafata: "z", acumMs: 300 });
  r.arata({ ...base, destinatar: "Ana", suprafata: "a", acumMs: 300 });
  r.arata({ ...base, versiune: 2, destinatar: "Ana", suprafata: "a", hash: h2, acumMs: 400 });
  const c = r.cineAVazut("f1");
  check("cineAVazut cunoscut true", c.ok === true && c.cunoscut === true);
  if (c.ok) {
    check("cineAVazut numar intrari", c.intrari.length === 5);
    check("cineAVazut ordine prima", c.intrari[0].destinatar === "Zoe");
    check("cineAVazut tie destinatar/suprafata 1", c.intrari[1].destinatar === "Ana" && c.intrari[1].suprafata === "a");
    check("cineAVazut tie destinatar/suprafata 2", c.intrari[2].destinatar === "Ana" && c.intrari[2].suprafata === "z");
    check("cineAVazut tie destinatar/suprafata 3", c.intrari[3].destinatar === "Bob");
    check("cineAVazut versiune 2 ultim", c.intrari[4].versiune === 2);
  }
  const c1 = r.cineAVazut("f1", 1);
  check("cineAVazut filtrare versiune", c1.ok === true && c1.intrari.length === 4 && c1.intrari.every(i => i.versiune === 1));
  const c3 = r.cineAVazut("f1", 3);
  check("cineAVazut versiune necunoscuta: cunoscut true, intrari goale", c3.ok === true && c3.cunoscut === true && c3.intrari.length === 0);
}

// ---- aVazut tie-break ----
{
  const r = new RegistruShownTo();
  r.arata({ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s1", hash: h1, acumMs: 100 });
  r.arata({ factId: "f1", versiune: 2, destinatar: "Ana", suprafata: "s2", hash: h2, acumMs: 100 });
  const a = r.aVazut("Ana", "f1");
  check("aVazut versiuneMaxima 2", a.ok === true && a.versiuneMaxima === 2);
  check("aVazut tie prima egala: alegere versiune mai mare", a.ok === true && a.ultimaVersiune === 2);
  check("aVazut ultimaAratareMs 100", a.ok === true && a.ultimaAratareMs === 100);
}

// ---- aVazut tie pe primaAratareMs ----
{
  const r = new RegistruShownTo();
  r.arata({ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s1", hash: h1, acumMs: 100 });
  r.arata({ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s2", hash: h1, acumMs: 200 });
  // s1: prima 100 ultima 100; s2: prima 200 ultima 200
  // facem ultima egala: re-arata s1 la 200
  r.arata({ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s1", hash: h1, acumMs: 200 });
  // acum ambele au ultima 200; prima s2=200 > prima s1=100
  const a = r.aVazut("Ana", "f1");
  check("aVazut tie ultima: prima mai mare castiga", a.ok === true && a.ultimaAratareMs === 200 && a.ultimaVersiune === 1);
  const c = r.cineAVazut("f1", 1);
  if (c.ok) {
    const s2 = c.intrari.find(i => i.suprafata === "s2");
    check("s2 prima 200", s2?.primaAratareMs === 200);
  }
}

// ---- aVazut necunoscut ----
{
  const r = new RegistruShownTo();
  const a = r.aVazut("Ana", "f1");
  check("aVazut necunoscut", a.ok === true && a.aVazut === false && a.versiuneMaxima === null && a.ultimaVersiune === null && a.ultimaAratareMs === null);
  const b = r.aVazut("", "f1");
  const c = r.aVazut("Ana", "");
  check("aVazut destinatar invalid", b.ok === false && b.cod === "intrare-invalida");
  check("aVazut factId invalid", c.ok === false && c.cod === "intrare-invalida");
}

// ---- expusiLaVersiuneVeche ----
{
  const r = new RegistruShownTo();
  r.arata({ factId: "f1", versiune: 1, destinatar: "Bob", suprafata: "s", hash: h1, acumMs: 10 });
  r.arata({ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s", hash: h1, acumMs: 20 });
  r.arata({ factId: "f1", versiune: 3, destinatar: "Ana", suprafata: "s", hash: h2, acumMs: 30 });
  r.arata({ factId: "f1", versiune: 2, destinatar: "Cora", suprafata: "s", hash: h3, acumMs: 40 });
  const res = r.expusiLaVersiuneVeche("f1", 3);
  check("expusi ok", res.ok === true && res.cunoscut === true);
  if (res.ok) {
    check("expusi numar", res.expusi.length === 2);
    check("expusi sortare Bob primul (Ana a vazut v3=curenta, nu e expusa)", res.expusi[0].destinatar === "Bob" && res.expusi[0].versiuneMaximaVazuta === 1);
    check("expusi Bob ultimaAratareMs 10", res.expusi[0].ultimaAratareMs === 10);
    check("expusi Cora a doua", res.expusi[1].destinatar === "Cora" && res.expusi[1].versiuneMaximaVazuta === 2);
    check("expusi Cora ultimaAratareMs 40", res.expusi[1].ultimaAratareMs === 40);
  }
}

// ---- expusi cu versiuneCurenta=1 (nimeni nu e vechi) ----
{
  const r = new RegistruShownTo();
  r.arata({ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s", hash: h1, acumMs: 10 });
  const res = r.expusiLaVersiuneVeche("f1", 1);
  check("expusi versiune curenta 1: nimeni expus", res.ok === true && res.expusi.length === 0);
}

// ---- expusi validare si necunoscut ----
{
  const r = new RegistruShownTo();
  const a = r.expusiLaVersiuneVeche("", 1);
  const b = r.expusiLaVersiuneVeche("f1", 0);
  const c = r.expusiLaVersiuneVeche("f1", 1.5);
  check("expusi factId invalid", a.ok === false && a.cod === "intrare-invalida");
  check("expusi versiune 0 invalid", b.ok === false && b.cod === "intrare-invalida");
  check("expusi versiune 1.5 invalid", c.ok === false && c.cod === "intrare-invalida");
  const d = r.expusiLaVersiuneVeche("necunoscut", 5);
  check("expusi necunoscut", d.ok === true && d.cunoscut === false && d.expusi.length === 0);
}

// ---- expusi ultimaAratareMs max per destinatar ----
{
  const r = new RegistruShownTo();
  r.arata({ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s1", hash: h1, acumMs: 10 });
  r.arata({ factId: "f1", versiune: 2, destinatar: "Ana", suprafata: "s1", hash: h2, acumMs: 30 });
  r.arata({ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s2", hash: h1, acumMs: 50 });
  const res = r.expusiLaVersiuneVeche("f1", 3);
  check("expusi Ana ultima max", res.ok === true && res.expusi.length === 1 && res.expusi[0].ultimaAratareMs === 50);
  check("expusi Ana versiuneMaximaVazuta 2", res.ok === true && res.expusi[0].versiuneMaximaVazuta === 2);
}

// ---- snapshot gol ----
{
  const r = new RegistruShownTo();
  const s = JSON.parse(r.snapshot());
  check("snapshot gol structura", s.versiune === 1 && s.salvatLaMs === null && Array.isArray(s.intrari) && s.intrari.length === 0);
}

// ---- snapshot cu ceas avansat de un apel esuat ----
{
  const r = new RegistruShownTo();
  const bad = r.arata({ ...base, versiune: 0, acumMs: 777 });
  check("apel esuat din validare", bad.ok === false);
  const s = JSON.parse(r.snapshot());
  check("snapshot: ceas NEavansat de apel esuat (contract pi16)", s.salvatLaMs === null && s.intrari.length === 0);
  const bad2 = r.arata({ ...base, hash: h2, acumMs: 888 });
  // f1 nu exista inca, deci hash-conflict nu apare; folosim alt scenariu
  const r2 = new RegistruShownTo();
  r2.arata({ ...base, acumMs: 100 });
  const hc = r2.arata({ ...base, hash: h2, acumMs: 555 });
  check("hash conflict esuat", hc.ok === false && hc.cod === "hash-conflict");
  const s2 = JSON.parse(r2.snapshot());
  check("snapshot: ceas NEavansat de hash-conflict (contract pi16)", s2.salvatLaMs === 100);
}

// ---- snapshot ordine inserare ----
{
  const r = new RegistruShownTo();
  r.arata({ factId: "f2", versiune: 1, destinatar: "Ana", suprafata: "s", hash: h1, acumMs: 10 });
  r.arata({ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s", hash: h2, acumMs: 20 });
  const s = JSON.parse(r.snapshot());
  check("snapshot ordine inserare", s.intrari[0].factId === "f2" && s.intrari[1].factId === "f1");
}

// ---- restore bază ----
{
  const r = new RegistruShownTo();
  r.arata({ factId: "f2", versiune: 1, destinatar: "Ana", suprafata: "s", hash: h1, acumMs: 10, chitantaId: "c1" });
  r.arata({ factId: "f1", versiune: 3, destinatar: "Bob", suprafata: "t", hash: h2, acumMs: 50 });
  const json = r.snapshot();
  const res = RegistruShownTo.restaureaza(json);
  check("restore ok", res.ok === true);
  if (res.ok) {
    const reg = res.registru;
    const c = reg.cineAVazut("f2");
    check("restore pastreaza intrare", c.ok === true && c.intrari.length === 1 && c.intrari[0].chitantaId === "c1");
    const a = reg.aVazut("Bob", "f1");
    check("restore aVazut", a.ok === true && a.versiuneMaxima === 3);
    const s = JSON.parse(reg.snapshot());
    check("restore ordine pastrata", s.intrari[0].factId === "f2" && s.intrari[1].factId === "f1");
    check("restore salvatLaMs 50", s.salvatLaMs === 50);
  }
}

// ---- restore cu salvatLaMs mai mare decat intrarile ----
{
  const json = JSON.stringify({
    versiune: 1,
    salvatLaMs: 500,
    intrari: [
      { factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s", hash: h1, chitantaId: null, primaAratareMs: 10, ultimaAratareMs: 20, numarAratari: 1 },
    ],
  });
  const res = RegistruShownTo.restaureaza(json);
  check("restore salvatLaMs mare ok", res.ok === true);
  if (res.ok) {
    const r = res.registru;
    const back = r.arata({ factId: "f2", versiune: 1, destinatar: "Bob", suprafata: "s", hash: h2, acumMs: 400 });
    check("restore salvatLaMs mare: ceas inapoi sub el", back.ok === false && back.cod === "ceas-inapoi");
    const eq = r.arata({ factId: "f2", versiune: 1, destinatar: "Bob", suprafata: "s", hash: h2, acumMs: 500 });
    check("restore salvatLaMs mare: egal acceptat", eq.ok === true);
  }
}

// ---- arata dupa restore: re-aratare si completa chitanta ----
{
  const json = JSON.stringify({
    versiune: 1,
    salvatLaMs: 100,
    intrari: [
      { factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s", hash: h1, chitantaId: null, primaAratareMs: 10, ultimaAratareMs: 20, numarAratari: 1 },
    ],
  });
  const res = RegistruShownTo.restaureaza(json);
  check("restore pentru re-aratare ok", res.ok === true);
  if (res.ok) {
    const r = res.registru;
    const same = r.arata({ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s", hash: h1, acumMs: 100, chitantaId: "chX" });
    check("restore: re-aratare la 100 > ultima 20 incrementeaza", same.ok === true && same.dejaInregistrat === false);
    if (same.ok) {
      check("restore: chitanta completata", same.intrare.chitantaId === "chX");
      check("restore: numar crescut la 2", same.intrare.numarAratari === 2);
      check("restore: prima neschimbata", same.intrare.primaAratareMs === 10);
    }
    const later = r.arata({ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s", hash: h1, acumMs: 150 });
    check("restore: arata la 150 creste numar", later.ok === true && later.dejaInregistrat === false && later.intrare.numarAratari === 3);
    if (later.ok) {
      check("restore: ultima 150", later.intrare.ultimaAratareMs === 150 && later.intrare.primaAratareMs === 10);
    }
  }
}

// ---- restore snapshot gol ----
{
  const json = JSON.stringify({ versiune: 1, salvatLaMs: null, intrari: [] });
  const res = RegistruShownTo.restaureaza(json);
  check("restore snapshot gol ok", res.ok === true);
  if (res.ok) {
    const s = JSON.parse(res.registru.snapshot());
    check("restore gol: salvatLaMs null", s.salvatLaMs === null && s.intrari.length === 0);
    const a = res.registru.arata({ ...base, acumMs: 0 });
    check("restore gol: ceas porneste liber (0 acceptat)", a.ok === true);
  }
}

// ---- restore invalid ----
{
  const cases: [string, string][] = [
    ["json invalid", "not json"],
    ["versiune 2", JSON.stringify({ versiune: 2, salvatLaMs: null, intrari: [] })],
    ["intrari non-array", JSON.stringify({ versiune: 1, salvatLaMs: null, intrari: {} })],
    ["salvatLaMs negativ", JSON.stringify({ versiune: 1, salvatLaMs: -1, intrari: [] })],
    ["salvatLaMs string", JSON.stringify({ versiune: 1, salvatLaMs: "10", intrari: [] })],
    ["intrari non-gol cu salvatLaMs null", JSON.stringify({ versiune: 1, salvatLaMs: null, intrari: [{ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s", hash: h1, chitantaId: null, primaAratareMs: 1, ultimaAratareMs: 2, numarAratari: 1 }] })],
    ["salvatLaMs < max ultima", JSON.stringify({ versiune: 1, salvatLaMs: 5, intrari: [{ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s", hash: h1, chitantaId: null, primaAratareMs: 1, ultimaAratareMs: 10, numarAratari: 1 }] })],
    ["prima > ultima", JSON.stringify({ versiune: 1, salvatLaMs: 10, intrari: [{ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s", hash: h1, chitantaId: null, primaAratareMs: 10, ultimaAratareMs: 5, numarAratari: 1 }] })],
    ["numarAratari 0", JSON.stringify({ versiune: 1, salvatLaMs: 10, intrari: [{ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s", hash: h1, chitantaId: null, primaAratareMs: 1, ultimaAratareMs: 10, numarAratari: 0 }] })],
    ["numarAratari 1.5", JSON.stringify({ versiune: 1, salvatLaMs: 10, intrari: [{ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s", hash: h1, chitantaId: null, primaAratareMs: 1, ultimaAratareMs: 10, numarAratari: 1.5 }] })],
    ["cheie duplicata", JSON.stringify({ versiune: 1, salvatLaMs: 10, intrari: [
      { factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s", hash: h1, chitantaId: null, primaAratareMs: 1, ultimaAratareMs: 10, numarAratari: 1 },
      { factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s", hash: h1, chitantaId: null, primaAratareMs: 2, ultimaAratareMs: 9, numarAratari: 1 },
    ] })],
    ["hash-conflict intre intrari", JSON.stringify({ versiune: 1, salvatLaMs: 10, intrari: [
      { factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s", hash: h1, chitantaId: null, primaAratareMs: 1, ultimaAratareMs: 10, numarAratari: 1 },
      { factId: "f1", versiune: 1, destinatar: "Bob", suprafata: "s", hash: h2, chitantaId: null, primaAratareMs: 2, ultimaAratareMs: 9, numarAratari: 1 },
    ] })],
    ["hash invalid", JSON.stringify({ versiune: 1, salvatLaMs: 10, intrari: [{ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s", hash: "bad", chitantaId: null, primaAratareMs: 1, ultimaAratareMs: 10, numarAratari: 1 }] })],
    ["chitantaId numar", JSON.stringify({ versiune: 1, salvatLaMs: 10, intrari: [{ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s", hash: h1, chitantaId: 5, primaAratareMs: 1, ultimaAratareMs: 10, numarAratari: 1 }] })],
    ["prima negativa", JSON.stringify({ versiune: 1, salvatLaMs: 10, intrari: [{ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s", hash: h1, chitantaId: null, primaAratareMs: -1, ultimaAratareMs: 10, numarAratari: 1 }] })],
  ];
  for (const [nume, json] of cases) {
    const res = RegistruShownTo.restaureaza(json);
    check("restore invalid: " + nume, res.ok === false && res.cod === "snapshot-invalid");
  }
}

// ---- restore capacitate ----
{
  const json = JSON.stringify({
    versiune: 1,
    salvatLaMs: 100,
    intrari: [
      { factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s", hash: h1, chitantaId: null, primaAratareMs: 1, ultimaAratareMs: 10, numarAratari: 1 },
      { factId: "f2", versiune: 1, destinatar: "Ana", suprafata: "s", hash: h2, chitantaId: null, primaAratareMs: 2, ultimaAratareMs: 10, numarAratari: 1 },
    ],
  });
  const res = RegistruShownTo.restaureaza(json, { maxIntrari: 1 });
  check("restore peste capacitate", res.ok === false && res.cod === "capacitate");
  const res2 = RegistruShownTo.restaureaza(json, { maxIntrari: 2 });
  check("restore exact la capacitate ok", res2.ok === true);
  if (res2.ok) {
    const over = res2.registru.arata({ factId: "f3", versiune: 1, destinatar: "Ana", suprafata: "s", hash: h3, acumMs: 100 });
    check("restore capacitate respectata", over.ok === false && over.cod === "capacitate");
  }
  const res3 = RegistruShownTo.restaureaza(json, { maxIntrari: 0 });
  check("restore opts invalid ignorat, foloseste max", res3.ok === true);
}

// ---- restore fara opts: capacitate max(10000, length) ----
{
  const json = JSON.stringify({ versiune: 1, salvatLaMs: 100, intrari: [] });
  const res = RegistruShownTo.restaureaza(json);
  check("restore fara opts ok", res.ok === true);
  if (res.ok) {
    const r = res.registru;
    const a = r.arata({ ...base, acumMs: 99 });
    check("restore ceas: 99 -> ceas inapoi", a.ok === false && a.cod === "ceas-inapoi");
    const b = r.arata({ ...base, acumMs: 100 });
    check("restore ceas: 100 acceptat", b.ok === true);
  }
}

// ---- expusi dupa restore ----
{
  const json = JSON.stringify({
    versiune: 1,
    salvatLaMs: 100,
    intrari: [
      { factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s", hash: h1, chitantaId: null, primaAratareMs: 1, ultimaAratareMs: 10, numarAratari: 1 },
    ],
  });
  const res = RegistruShownTo.restaureaza(json);
  if (res.ok) {
    const e = res.registru.expusiLaVersiuneVeche("f1", 2);
    check("restore expusi Ana", e.ok === true && e.expusi.length === 1 && e.expusi[0].destinatar === "Ana");
  } else {
    check("restore expusi setup", false);
  }
}

// ---- snapshot/restore roundtrip complet ----
{
  const r = new RegistruShownTo({ maxIntrari: 5 });
  r.arata({ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s", hash: h1, acumMs: 10 });
  r.arata({ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s", hash: h1, acumMs: 30 });
  r.arata({ factId: "f2", versiune: 2, destinatar: "Bob", suprafata: "t", hash: h2, acumMs: 40, chitantaId: "c9" });
  const res = RegistruShownTo.restaureaza(r.snapshot(), { maxIntrari: 5 });
  check("roundtrip ok", res.ok === true);
  if (res.ok) {
    const c = res.registru.cineAVazut("f1", 1);
    check("roundtrip numarAratari 2", c.ok === true && c.intrari[0].numarAratari === 2);
    check("roundtrip ultima 30", c.ok === true && c.intrari[0].ultimaAratareMs === 30 && c.intrari[0].primaAratareMs === 10);
    const c2 = res.registru.cineAVazut("f2", 2);
    check("roundtrip chitanta c9", c2.ok === true && c2.intrari[0].chitantaId === "c9");
  }
}

// ---- maxIntrari invalid in constructor -> implicit 10000 ----
{
  const r = new RegistruShownTo({ maxIntrari: 0 });
  for (let i = 0; i < 3; i++) {
    r.arata({ factId: "f" + i, versiune: 1, destinatar: "Ana", suprafata: "s", hash: h1, acumMs: i });
  }
  const c = r.cineAVazut("f2");
  check("maxIntrari 0 foloseste implicit", c.ok === true && c.cunoscut === true);
}

// ---- cheie cu alta suprafata/destinatar nu da conflict de chitanta inutil ----
{
  const r = new RegistruShownTo();
  r.arata({ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s1", hash: h1, acumMs: 10, chitantaId: "c1" });
  const res = r.arata({ factId: "f1", versiune: 1, destinatar: "Ana", suprafata: "s2", hash: h1, acumMs: 20, chitantaId: "c2" });
  check("cheie diferita cu hash identic ok", res.ok === true);
  const c = r.cineAVazut("f1", 1);
  check("doua intrari pentru aceeasi versiune", c.ok === true && c.intrari.length === 2);
}

console.log(`Total: ${pass + fail}, trecute: ${pass}, esuate: ${fail}`);
process.exit(fail > 0 ? 1 : 0);

