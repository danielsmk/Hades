import assert from "./assert-shim.ts";
import { creeazaRegistruTwin } from "../src/twin-test.ts";

let n = 0;
const v = (cond: unknown, mesaj: string) => { assert.ok(cond, mesaj); n++; };

const twin = creeazaRegistruTwin();
v(twin.scorFidelitate().fidelitate === null, "fără evaluări scorul e null");

v(twin.adauga({ id: "p1", subiect: "rutina", predictie: "Lord alege varianta scurtă", incredere: 0.8, fapteFolosite: ["preferă scurt"], creataLa: 100 }).ok, "p1 adăugată");
v(twin.adauga({ id: "p2", subiect: "rutina", predictie: "Lord amână", incredere: 0.6, fapteFolosite: ["istoric amânări"], creataLa: 100 }).ok, "p2 adăugată");

// Validări fail-closed.
v(!twin.adauga({ id: "p1", subiect: "x", predictie: "y", incredere: 0.5, fapteFolosite: ["f"], creataLa: 100 }).ok, "id duplicat respins");
v(!twin.adauga({ id: "p3", subiect: "x", predictie: "y", incredere: 1.5, fapteFolosite: ["f"], creataLa: 100 }).ok, "încredere >1 respinsă");
v(!twin.adauga({ id: "p3", subiect: "x", predictie: "y", incredere: 0.5, fapteFolosite: [], creataLa: 100 }).ok, "fără fapte respinsă");

v(twin.evalueaza("p1", { corect: true, la: 200 }).ok, "p1 corectă");
const ev2 = twin.evalueaza("p2", { corect: false, la: 300, corectiePropusa: "Lord decide imediat dimineața" });
v(ev2.ok && ev2.propunere?.stare === "propusa-neaplicata", "corecția e doar propunere");
v(twin.listaPropuneri().length === 1, "o propunere înregistrată, neaplicată");

// Re-evaluare și necunoscută respinse; evaluare înainte de creare respinsă.
v(!twin.evalueaza("p1", { corect: false, la: 400 }).ok, "re-evaluare respinsă");
v(!twin.evalueaza("nu-exista", { corect: true, la: 400 }).ok, "necunoscută respinsă");
twin.adauga({ id: "p4", subiect: "x", predictie: "y", incredere: 0.5, fapteFolosite: ["f"], creataLa: 500 });
v(!twin.evalueaza("p4", { corect: true, la: 400 }).ok, "evaluare înainte de creare respinsă");

// Scor: 1/2 corecte; Brier = ((0.8-1)^2 + (0.6-0)^2)/2 = 0.2; fidelitate 0.8.
const scor = twin.scorFidelitate();
v(scor.evaluate === 2 && scor.corecte === 1 && scor.inAsteptare === 1, "numărători scor");
v(Math.abs(scor.acuratete! - 0.5) < 1e-9, "acuratețe 0.5");
v(Math.abs(scor.scorBrier! - 0.2) < 1e-9, "Brier 0.2");
v(Math.abs(scor.fidelitate! - 0.8) < 1e-9, "fidelitate 0.8");

// Serie în timp cronologică, cumulativă.
const serie = twin.serieFidelitate();
v(serie.length === 2 && serie[0].la === 200 && serie[1].la === 300, "serie cronologică");
v(serie[0].acuratete === 1 && serie[1].acuratete === 0.5, "serie cumulativă");

console.log(`OK twin-test: ${n} verificări`);
