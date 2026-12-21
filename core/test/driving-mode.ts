import { stareInitiala, porneste, primeste, incearcaAprobare, poateAproba, opreste, type ElementPrimit } from "../src/driving-mode.ts";

let n = 0;
function assert(cond: boolean, mesaj: string): void {
  n += 1;
  if (!cond) throw new Error(`EȘEC: ${mesaj}`);
}

const el = (id: string, urgenta: ElementPrimit["urgenta"], marime: ElementPrimit["marime"] = "mica"): ElementPrimit => ({
  id, titlu: `Titlu ${id}`, urgenta, marime, detaliu: `DETALIU-SECRET-${id}`,
});

// Inactiv: aprobare permisă, primire fără parcare
assert(poateAproba(stareInitiala(), "mare"), "inactiv: poate aproba");
assert(incearcaAprobare(stareInitiala(), el("a", "mica"), 100).permis, "inactiv: aprobare permisă");
const p0 = primeste(stareInitiala(), el("a", "mica"), 100);
assert(p0.acceptat && p0.stare.parcate.length === 0, "inactiv: nu parchează");

const pornit = porneste(stareInitiala(), 1000);
assert(pornit.stare.activ, "pornire mod condus");
assert(!porneste(pornit.stare, 2000).stare.parcate.length && porneste(pornit.stare, 2000).stare.inceputLaMs === 1000, "re-pornire nu resetează");
assert(!porneste(stareInitiala(), NaN).stare.activ, "pornire cu timp invalid refuzată");

let s = pornit.stare;
assert(!poateAproba(s, "mica") && !poateAproba(s, "mare"), "în mers: nicio aprobare, nici mică nici mare");

// Primire în mers: citibil doar titlu+urgență, detaliul nu apare nicăieri în citibil
const p1 = primeste(s, el("x", "medie"), 2000);
s = p1.stare;
assert(p1.acceptat && s.parcate.length === 1, "element parcat în mers");
assert(p1.citibil!.titlu === "Titlu x" && p1.citibil!.urgenta === "medie", "citibil: titlu+urgență");
assert(!JSON.stringify(p1.citibil).includes("DETALIU-SECRET"), "detaliul nu e în citibil");
assert(!("detaliu" in p1.citibil!), "citibilul nu are câmp detaliu");

// Aprobare mare și mică în mers: blocate + parcate
const apMare = incearcaAprobare(s, el("mare1", "mare", "mare"), 3000);
s = apMare.stare;
assert(!apMare.permis && apMare.parcat, "aprobare mare blocată+parcată");
assert(apMare.eticheta.includes("nimic mare"), "etichetă română pentru mare");
const apMica = incearcaAprobare(s, el("mica1", "critica"), 4000);
s = apMica.stare;
assert(!apMica.permis && apMica.parcat, "aprobare mică blocată+parcată");

// Duplicate și invalide: fail-closed
assert(!primeste(s, el("x", "mica"), 5000).acceptat, "id duplicat refuzat");
assert(!primeste(s, { ...el("y", "mica"), titlu: " " }, 5000).acceptat, "titlu gol refuzat");
assert(!primeste(s, { ...el("y", "mica"), urgenta: "urgent" as never }, 5000).acceptat, "urgență invalidă refuzată");
assert(!incearcaAprobare(s, el("z", "mica"), NaN).permis, "timp invalid: aprobare refuzată");

// Oprire cu timp invalid: rămâne activ
assert(opreste(s, NaN).stare.activ, "oprire timp invalid: rămâne în mod condus");

// Oprire: rezumat ordonat critică întâi, numărători corecte, fără detalii
const op = opreste(s, 9000);
assert(!op.stare.activ && op.stare.parcate.length === 0, "oprit și golit");
assert(op.rezumat.totalParcate === 3, "3 parcate în rezumat");
assert(op.rezumat.aprobariParcate === 2, "2 aprobări parcate");
assert(op.rezumat.peUrgenta.critica === 1 && op.rezumat.peUrgenta.mare === 1 && op.rezumat.peUrgenta.medie === 1, "numărători pe urgență");
assert(op.rezumat.titluri[0].urgenta === "critica", "critica prima în rezumat");
assert(!JSON.stringify(op.rezumat).includes("DETALIU-SECRET"), "rezumatul nu conține detalii");

console.log(`driving-mode: ${n}/${n} teste trecute`);
