import { RegistruSesiuni } from "../src/concurrent-sessions.ts";

let pass = 0, fail = 0;
const check = (nume: string, cond: boolean) => {
  if (cond) { pass++; console.log("✓", nume); }
  else { fail++; console.log("✗", nume); }
};

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v));

// ---------------------------------------------------------------- (1) simetrie interleaving, operație necomutativă
{
  const run = (ordine: ("A" | "B")[]) => {
    const r = new RegistruSesiuni({ maxSesiuni: 10 });
    const a = r.deschide("A", "oa", 0, 60000);
    const b = r.deschide("B", "ob", 0, 60000);
    let t = 1;
    for (const which of ordine) {
      const s = which === "A" ? a : b;
      const id = which;
      if (!s.ok) throw new Error("deschidere eșuată");
      const cur = r.citeste(id);
      if (!cur.ok) throw new Error("citire eșuată");
      const contor = ((cur.stare as any)?.contor ?? 0) + 1; // corecție mecanică: stare inițială null
      const lista = [...((cur.stare as any)?.lista ?? []), `${which}#${contor}`];
      const w = r.scrie(id, which === "A" ? "oa" : "ob", s.lease.epoch, { contor, lista }, t++);
      if (!w.ok) throw new Error("scriere eșuată");
    }
    const fa = r.citeste("A"), fb = r.citeste("B");
    if (!fa.ok || !fb.ok) throw new Error("citire finală eșuată");
    return {
      A: { contor: (fa.stare as any).contor, lista: (fa.stare as any).lista, epoch: fa.epoch, owner: fa.owner },
      B: { contor: (fb.stare as any).contor, lista: (fb.stare as any).lista, epoch: fb.epoch, owner: fb.owner },
    };
  };

  const ab = run(["A", "B", "A", "B", "A", "B"]);
  const ba = run(["B", "A", "B", "A", "B", "A"]);

  check("interleaving: contor A identic A-B vs B-A", ab.A.contor === ba.A.contor && ab.A.contor === 3);
  check("interleaving: contor B identic A-B vs B-A", ab.B.contor === ba.B.contor && ab.B.contor === 3);
  check("interleaving: listă A identică (ordine proprie păstrată)", JSON.stringify(ab.A.lista) === JSON.stringify(ba.A.lista) && JSON.stringify(ab.A.lista) === JSON.stringify(["A#1", "A#2", "A#3"]));
  check("interleaving: listă B identică (ordine proprie păstrată)", JSON.stringify(ab.B.lista) === JSON.stringify(ba.B.lista) && JSON.stringify(ab.B.lista) === JSON.stringify(["B#1", "B#2", "B#3"]));
  check("interleaving: stări finale per sesiune egale", JSON.stringify(ab) === JSON.stringify(ba));
  check("interleaving: operatia e necomutativa (append diferit)", JSON.stringify(ab.A.lista) !== JSON.stringify(ab.B.lista));
}

// ---------------------------------------------------------------- (2) anti-ABA complet
{
  const r = new RegistruSesiuni({ maxSesiuni: 10 });
  const a = r.deschide("doc", "A", 0, 1000);
  check("anti-ABA: A deschide ok", a.ok === true);
  if (a.ok) {
    const epA = a.lease.epoch;
    check("anti-ABA: epoch inițial A", typeof epA === "number");

    // A scrie cu epoch v0 (în timp)
    const w0 = r.scrie("doc", "A", epA, { v: 1 }, 500);
    check("anti-ABA: A scrie epoch v0 ok", w0.ok === true);

    // expiră lease A: t = 1000 (>= expiraLaMs 1000)
    const b = r.deschide("doc", "B", 1000, 5000);
    check("anti-ABA: B preia după expirare ok", b.ok === true);
    if (b.ok) {
      check("anti-ABA: epoch B = epochA + 1", b.lease.epoch === epA + 1);
      const cur = r.citeste("doc");
      check("anti-ABA: stare păstrată la preluare", cur.ok === true && cur.ok && (cur.stare as any).v === 1);
      check("anti-ABA: owner B după preluare", cur.ok === true && cur.ok && cur.owner === "B");

      // A încearcă scriere cu epoch vechi cât timp B e activ => fencing
      const wA1 = r.scrie("doc", "A", epA, { v: 99 }, 1200);
      check("anti-ABA: A cu epoch vechi respins (fencing) în timpul lease B", wA1.ok === false && !wA1.ok && wA1.cod === "fencing");
      const cit1 = r.citeste("doc");
      check("anti-ABA: fencing fără efect pe stare", cit1.ok && (cit1.stare as any).v === 1);

      // B expiră: expiraLaMs = 1000 + 5000 = 6000
      const tAfter = 6000;
      // A revine cu epoch vechi chiar după ce B a expirat => respins
      const wA2 = r.scrie("doc", "A", epA, { v: 77 }, tAfter);
      check("anti-ABA: A cu epoch vechi respins și după expirarea lui B", wA2.ok === false);
      check("anti-ABA: cod fencing pentru epoch vechi", wA2.ok === false && !wA2.ok && wA2.cod === "fencing");

      const cit2 = r.citeste("doc");
      check("anti-ABA: stare intactă după încercările A", cit2.ok && (cit2.stare as any).v === 1);
      check("anti-ABA: citeste arată pierdut lease (activ=false)", cit2.ok && cit2.activ === false);

      // A preia din nou după expirare => epoch crește din nou
      const a2 = r.deschide("doc", "A", tAfter, 4000);
      check("anti-ABA: A re-preluare după expirare ok", a2.ok === true && a2.ok && a2.lease.epoch === epA + 2);
      check("anti-ABA: state păstrat la re-preluare A", (r.citeste("doc") as any).stare.v === 1);
      // epoch vechi iarăși respins
      const wA3 = r.scrie("doc", "A", epA, { v: 55 }, tAfter + 1);
      check("anti-ABA: epoch v0 respins permanent", wA3.ok === false && !wA3.ok && wA3.cod === "fencing");
      // epoch curent funcționează
      const wA4 = r.scrie("doc", "A", a2.ok ? a2.lease.epoch : -1, { v: 2 }, tAfter + 2);
      check("anti-ABA: epoch curent acceptat", wA4.ok === true);
    }
  }
}

// ---------------------------------------------------------------- (3) crash / snapshot cu 2 expirate + 1 vie
{
  const r = new RegistruSesiuni({ maxSesiuni: 10 });
  const s1 = r.deschide("s1", "o1", 0, 1000);
  const s2 = r.deschide("s2", "o2", 0, 1000);
  const s3 = r.deschide("s3", "o3", 0, 100000);
  check("crash: 3 sesiuni deschise", s1.ok && s2.ok && s3.ok);
  if (s1.ok && s2.ok && s3.ok) {
    r.scrie("s1", "o1", s1.lease.epoch, { n: 1 }, 100);
    r.scrie("s2", "o2", s2.lease.epoch, { n: 2 }, 100);
    r.scrie("s3", "o3", s3.lease.epoch, { n: 3 }, 100);

    // snapshot la t=2000: s1, s2 expirate (expiraLaMs=1000), s3 vie (expiraLaMs=100000)
    const snap = r.snapshot(2000);
    check("crash: snapshot e string JSON valid", typeof snap === "string" && (() => { try { JSON.parse(snap); return true; } catch { return false; } })());
    const parsed = JSON.parse(snap);
    check("crash: snapshot versiune 1 + salvatLaMs", parsed.versiune === 1 && parsed.salvatLaMs === 2000);
    check("crash: snapshot conține 3 sesiuni", Array.isArray(parsed.sesiuni) && parsed.sesiuni.length === 3);

    const rest = (RegistruSesiuni as any).restaureaza(snap, 2000) as { ok: boolean; registru?: RegistruSesiuni; expirate?: string[]; cod?: string };
    check("crash: restore ok", rest.ok === true);
    if (rest.ok && rest.registru) {
      const reg = rest.registru;
      const exp: string[] = rest.expirate ?? [];
      check("crash: expirate conține s1 și s2", exp.includes("s1") && exp.includes("s2") && !exp.includes("s3"));
      check("crash: expirate length 2", exp.length === 2);

      const c1 = reg.citeste("s1");
      check("crash: s1 restaurată cu owner null", c1.ok === true && c1.ok && c1.owner === null);
      check("crash: s1 stare păstrată", c1.ok === true && c1.ok && (c1.stare as any).n === 1);
      check("crash: s1 epoch păstrat", c1.ok === true && c1.ok && c1.epoch === s1.lease.epoch);

      const c2 = reg.citeste("s2");
      check("crash: s2 owner null + stare + epoch", c2.ok === true && c2.ok && c2.owner === null && (c2.stare as any).n === 2 && c2.epoch === s2.lease.epoch);

      const c3 = reg.citeste("s3");
      check("crash: s3 vie (owner păstrat)", c3.ok === true && c3.ok && c3.owner === "o3" && c3.activ === true);

      // vie scrie mai departe with same epoch
      const w3 = reg.scrie("s3", "o3", s3.lease.epoch, { n: 33 }, 3000);
      check("crash: s3 vie scrie mai departe cu epoch păstrat", w3.ok === true);
      const c3b = reg.citeste("s3");
      check("crash: s3 stare actualizată", c3b.ok === true && c3b.ok && (c3b.stare as any).n === 33);

      // expirate preluate cu epoch crescut
      const p1 = reg.deschide("s1", "o1b", 3000, 50000);
      check("crash: s1 preluată cu epoch crescut", p1.ok === true && p1.ok && p1.lease.epoch === s1.lease.epoch + 1);
      const c1b = reg.citeste("s1");
      check("crash: s1 stare păstrată la preluare", c1b.ok === true && c1b.ok && (c1b.stare as any).n === 1 && c1b.owner === "o1b");

      const p2 = reg.deschide("s2", "o2b", 3001, 50000);
      check("crash: s2 preluată cu epoch crescut", p2.ok === true && p2.ok && p2.lease.epoch === s2.lease.epoch + 1);

      // epoch vechi respins după restore/preluare
      const ws1 = reg.scrie("s1", "o1", s1.lease.epoch, { n: 999 }, 3002);
      check("crash: epoch vechi s1 respins după preluare", ws1.ok === false && !ws1.ok && ws1.cod === "fencing");
    }
  }
}

// ---------------------------------------------------------------- (4) ceas înapoi pe deschide și pe reinnoieste
{
  const r = new RegistruSesiuni({ maxSesiuni: 10 });
  const d = r.deschide("k", "o", 1000, 5000);
  check("ceas: deschide la 1000 ok", d.ok === true);
  if (d.ok) {
    const ep = d.lease.epoch;
    const rn = r.reinnoieste("k", "o", ep, 2000, 5000);
    check("ceas: reinnoieste la 2000 ok", rn.ok === true);

    // deschide cu ceas înapoi
    const backOpen = r.deschide("k2", "o2", 1500, 5000);
    check("ceas: deschide cu ceas înapoi => ceas-inapoi", backOpen.ok === false && !backOpen.ok && backOpen.cod === "ceas-inapoi");
    check("ceas: deschide cu ceas înapoi fără efect (k2 inexistent)", (() => { const c = r.citeste("k2"); return c.ok === false && c.cod === "inexistenta"; })());

    // reinnoieste cu ceas înapoi
    const backRenew = r.reinnoieste("k", "o", ep, 1500, 5000);
    check("ceas: reinnoieste cu ceas înapoi => ceas-inapoi", backRenew.ok === false && !backRenew.ok && backRenew.cod === "ceas-inapoi");
    const cAfter = r.citeste("k");
    check("ceas: reinnoieste înapoi fără efect (expirare neschimbată)", cAfter.ok === true && cAfter.ok && cAfter.expiraLaMs === 7000);

    // scrie cu ceas înapoi
    const backWrite = r.scrie("k", "o", ep, { x: 1 }, 1600);
    check("ceas: scrie cu ceas înapoi => ceas-inapoi", backWrite.ok === false && !backWrite.ok && backWrite.cod === "ceas-inapoi");

    // snapshot cu ceas înapoi
    const backSnap = r.snapshot(1700);
    check("ceas: snapshot cu ceas înapoi păstrează salvatLaMs=ultima valoare", JSON.parse(backSnap).salvatLaMs === 2000);

    // acumMs >= ultima valoare validă (2000) trebuie să funcționeze
    const okAgain = r.reinnoieste("k", "o", ep, 2000, 5000);
    check("ceas: după ceas înapoi, acumMs=2000 (=ultimul valid? sau >=) acceptat", okAgain.ok === true);
    const okAfter = r.scrie("k", "o", ep, { x: 2 }, 2500);
    check("ceas: după ceas înapoi, acumMs=2500 acceptat", okAfter.ok === true);
    const okRenew = r.reinnoieste("k", "o", ep, 2500, 5000);
    check("ceas: reinnoieste setează expiraLaMs=acumMs+ttl", okRenew.ok === true && (r.citeste("k") as any).expiraLaMs === 2500 + 5000);
  }
}

// ---------------------------------------------------------------- (5) mutare adâncă ambele direcții
{
  const r = new RegistruSesiuni({ maxSesiuni: 10 });
  const d = r.deschide("deep", "ow", 0, 100000);
  check("deep: deschide ok", d.ok === true);
  if (d.ok) {
    const ep = d.lease.epoch;

    // input mutat după scrie -> nu afectează starea internă
    const input = { a: { b: { c: [1, 2, 3] } }, s: "inițial" };
    const w = r.scrie("deep", "ow", ep, input, 10);
    check("deep: scrie ok", w.ok === true);
    input.a.b.c.push(999);
    input.s = "MUTAT";
    const c1 = r.citeste("deep");
    check("deep: mutarea input-ului nu afectează starea", c1.ok === true && c1.ok && JSON.stringify(c1.stare) === JSON.stringify({ a: { b: { c: [1, 2, 3] } }, s: "inițial" }));

    // output mutat după citeste -> nu afectează starea internă
    if (c1.ok) {
      const out = c1.stare as any;
      out.a.b.c.push(777);
      out.s = "MUTAT-OUT";
      const c2 = r.citeste("deep");
      check("deep: mutarea output-ului nu afectează starea", c2.ok === true && c2.ok && JSON.stringify(c2.stare) === JSON.stringify({ a: { b: { c: [1, 2, 3] } }, s: "inițial" }));
    }

    // mutarea lease-ului returnat de deschide nu corupe nimic
    const dl = r.deschide("deep2", "ow2", 20, 100000);
    if (dl.ok) {
      (dl.lease as any).owner = "HACK";
      const cL = r.citeste("deep2");
      check("deep: mutarea lease returnat nu afectează owner", cL.ok && cL.ok && cL.owner === "ow2");
    }

    // mutarea snapshot-ului nu afectează registrul
    const snapStr = r.snapshot(30);
    const ok1 = (() => { try { JSON.parse(snapStr); return true; } catch { return false; } })();
    check("deep: snapshot valid după mutări", ok1);
  }
}

// ---------------------------------------------------------------- extra: celelalte clauze de contract
{
  const r = new RegistruSesiuni({ maxSesiuni: 2 });

  // ttl
  check("ttl: 0 respins", (r.deschide("t1", "o", 0, 0) as any).cod === "ttl-nepermis");
  check("ttl: negativ respins", (r.deschide("t1", "o", 0, -5) as any).cod === "ttl-nepermis");
  check("ttl: > 86400000 respins", (r.deschide("t1", "o", 0, 86400001) as any).cod === "ttl-nepermis");
  check("ttl: NaN respins", (r.deschide("t1", "o", 0, NaN) as any).cod === "ttl-nepermis");
  check("ttl: 86400000 acceptat (granița)", (r.deschide("tlim", "o", 0, 86400000) as any).ok === true);

  // id/owner goale
  check("intrare: id gol respins", (r.deschide("", "o", 0, 1000) as any).cod === "intrare-invalida");
  check("intrare: owner gol respins", (r.deschide("x", "", 0, 1000) as any).cod === "intrare-invalida");

  // capacitate
  r.deschide("cap2", "o", 0, 1000); // corecție mecanică: al doilea loc
  const c3 = r.deschide("cap3", "o", 0, 1000);
  check("capacitate: peste maxSesiuni => capacitate", c3.ok === false && !c3.ok && c3.cod === "capacitate");

  // inexistent
  check("inexistenta: citeste inexistent => inexistenta", (() => { const x = r.citeste("nu"); return x.ok === false && x.cod === "inexistenta"; })());

  // ocupata / idempotent
  const reg2 = new RegistruSesiuni({ maxSesiuni: 5 });
  const d1 = reg2.deschide("z", "owner1", 0, 10000);
  check("ocupata: deschidere ok", d1.ok === true);
  if (d1.ok) {
    const other = reg2.deschide("z", "owner2", 5, 10000);
    check("ocupata: alt owner => ocupata", other.ok === false && !other.ok && other.cod === "ocupata");
    const same = reg2.deschide("z", "owner1", 5, 10000);
    check("ocupata: același owner idempotent epoch+expirare neschimbate", same.ok === true && same.ok && same.lease.epoch === d1.lease.epoch && same.lease.expiraLaMs === d1.lease.expiraLaMs);
  }

  // lease expirat la scrie
  const reg3 = new RegistruSesiuni({ maxSesiuni: 5 });
  const e1 = reg3.deschide("e", "oe", 0, 1000);
  if (e1.ok) {
    const expWrite = reg3.scrie("e", "oe", e1.lease.epoch, { z: 1 }, 1000);
    check("lease-expirat: scrie la acumMs==expiraLaMs => lease-expirat", expWrite.ok === false && !expWrite.ok && expWrite.cod === "lease-expirat");
    check("lease-expirat: fără efect pe stare", (() => { const c = reg3.citeste("e"); return c.ok && c.stare === null; })());
  }

  // stare invalida
  const reg4 = new RegistruSesiuni({ maxSesiuni: 5 });
  const s = reg4.deschide("st", "ost", 0, 100000);
  if (s.ok) {
    const ep = s.lease.epoch;
    check("stare: funcție respinsă", (reg4.scrie("st", "ost", ep, { f: () => 1 }, 10) as any).cod === "stare-invalida");
    const cyc: any = {}; cyc.self = cyc;
    check("stare: ciclu respins", (reg4.scrie("st", "ost", ep, cyc, 11) as any).cod === "stare-invalida");
    check("stare: undefined respins", (reg4.scrie("st", "ost", ep, { u: undefined }, 12) as any).cod === "stare-invalida");
    check("stare: NaN respins", (reg4.scrie("st", "ost", ep, { n: NaN }, 13) as any).cod === "stare-invalida");
    check("stare: Infinity respins", (reg4.scrie("st", "ost", ep, { n: Infinity }, 14) as any).cod === "stare-invalida");
    check("stare: Map respins", (reg4.scrie("st", "ost", ep, new Map(), 15) as any).cod === "stare-invalida");
    check("stare: Date respins", (reg4.scrie("st", "ost", ep, new Date(), 16) as any).cod === "stare-invalida");
    check("stare: toate eșuate fără efect", (() => { const c = reg4.citeste("st"); return c.ok && c.stare === null; })());
    check("stare: JSON pur valid acceptat", reg4.scrie("st", "ost", ep, { a: [1, "x", null, true], b: { c: 2 } }, 17).ok === true);
  }
}

// ---------------------------------------------------------------- restore: invalide
{
  const validSnap = JSON.stringify({
    versiune: 1, salvatLaMs: 100,
    sesiuni: [{ sessionId: "a", owner: "o", epoch: 1, expiraLaMs: 500, stare: { k: 1 } }],
  });
  const rr = (RegistruSesiuni as any).restaureaza(validSnap, 200);
  check("restore: snapshot valid ok", rr.ok === true && rr.registru !== undefined);

  const cases: [string, any][] = [
    ["JSON invalid", "{nu json"],
    ["versiune greșită", JSON.stringify({ versiune: 2, salvatLaMs: 0, sesiuni: [] })],
    ["lipsă salvatLaMs", JSON.stringify({ versiune: 1, sesiuni: [] })],
    ["sesiuni nu e array", JSON.stringify({ versiune: 1, salvatLaMs: 0, sesiuni: {} })],
    ["element invalid", JSON.stringify({ versiune: 1, salvatLaMs: 0, sesiuni: [{ sessionId: 5 }] })],
    ["duplicat", JSON.stringify({ versiune: 1, salvatLaMs: 0, sesiuni: [
      { sessionId: "d", owner: "o", epoch: 1, expiraLaMs: 500, stare: {} },
      { sessionId: "d", owner: "o2", epoch: 2, expiraLaMs: 600, stare: {} },
    ] })],
  ];
  for (const [nume, input] of cases) {
    const res = (RegistruSesiuni as any).restaureaza(input, 200);
    check(`restore invalid: ${nume} => snapshot-invalid`, res.ok === false && res.cod === "snapshot-invalid");
  }

  // restore expirate + preluare
  const snapExp = JSON.stringify({
    versiune: 1, salvatLaMs: 100,
    sesiuni: [
      { sessionId: "ex", owner: "oe", epoch: 3, expiraLaMs: 150, stare: { v: 7 } },
      { sessionId: "live", owner: "ol", epoch: 1, expiraLaMs: 9999, stare: { v: 8 } },
    ],
  });
  const re = (RegistruSesiuni as any).restaureaza(snapExp, 1000);
  check("restore expirate: ok", re.ok === true);
  if (re.ok) {
    check("restore expirate: expirate=[ex]", Array.isArray(re.expirate) && re.expirate.length === 1 && re.expirate[0] === "ex");
    const ce = re.registru.citeste("ex");
    check("restore expirate: owner null, stare+epoch păstrate", ce.ok && ce.owner === null && ce.epoch === 3 && (ce.stare as any).v === 7);
    const cl = re.registru.citeste("live");
    check("restore expirate: sesiunea vie păstrată", cl.ok && cl.owner === "ol" && cl.epoch === 1 && cl.activ === true);
    const pre = re.registru.deschide("ex", "nou", 1000, 5000);
    check("restore expirate: preluare după restore => epoch+1", pre.ok === true && pre.ok && pre.lease.epoch === 4);
  }
}

console.log(`\nconcurrent-sessions-heldout: ${pass} trecute, ${fail} picate`);
process.exit(fail ? 1 : 0);
