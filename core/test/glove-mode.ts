import { SPECIFICATIE, tintaValida, porneste, curent, decide, incearcaTastare, opreste } from "../src/glove-mode.ts";

let n = 0;
function assert(cond: boolean, mesaj: string): void {
  n += 1;
  if (!cond) throw new Error(`EȘEC: ${mesaj}`);
}

// Specificație: ținte uriașe, zero tastare, 3 acțiuni
assert(SPECIFICATIE.dimensiuneTintaMinPx >= 96, "țintă uriașă (≥96px)");
assert(SPECIFICATIE.campuriTextPermise === false, "zero câmpuri text");
assert(SPECIFICATIE.actiuniPermise.join() === "aproba,respinge,amana", "doar 3 acțiuni");
assert(tintaValida(120) && !tintaValida(48) && !tintaValida(NaN), "ținte mici respinse");

const elemente = [
  { id: "1", titlu: "Trimite raportul", marime: "mica" as const },
  { id: "2", titlu: "Șterge arhiva", marime: "mare" as const },
  { id: "3", titlu: "Reprogramează", marime: "mica" as const },
  { id: "4", titlu: "Confirmă livrarea", marime: "mica" as const },
];
const p = porneste(elemente, 1000);
assert(p.pornit && p.stare.activ, "pornire mod mănușă");
assert(curent(p.stare)!.id === "1", "curentul e primul");

// Fail-closed la pornire
assert(!porneste([...elemente, elemente[0]], 1000).pornit, "id duplicat refuzat");
assert(!porneste([{ id: "", titlu: "x", marime: "mica" }], 1000).pornit, "id gol refuzat");
assert(!porneste(elemente, NaN).pornit, "timp invalid refuzat");

// Zero tastare
assert(!incearcaTastare(p.stare).permis, "tastarea blocată");

let s = p.stare;
let d = decide(s, "aproba", 2000);
s = d.stare;
assert(d.acceptata && d.urmatorul!.id === "2", "aprobare avansează coada");

// Decizie mare: aprobarea blocată, amânarea permisă, starea neschimbată la blocare
const blocat = decide(s, "aproba", 3000);
assert(!blocat.acceptata && blocat.stare.coada.length === 3, "mare nu se aprobă cu mănușa");
d = decide(s, "amana", 3000);
s = d.stare;
assert(d.acceptata && curent(s)!.id === "3", "amânare scoate din sesiune (fără buclă)");

d = decide(s, "respinge", 4000);
s = d.stare;
assert(d.acceptata && curent(s)!.id === "4", "respingere avansează");

// Acțiuni invalide / timp invalid: fără schimbare
assert(!decide(s, "sterge" as never, 5000).acceptata, "acțiune necunoscută refuzată");
assert(!decide(s, "aproba", NaN).acceptata, "timp invalid refuzat");
assert(s.coada.length === 1 && s.decizii.length === 3, "starea neatinsă de refuzuri");

// Ieșire din parcare cu rămas nedecis: rezumat complet
assert(opreste(s, NaN).stare.activ, "oprire timp invalid: rămâne activ");
const op = opreste(s, 9000);
assert(!op.stare.activ && op.rezumat !== null, "oprit cu rezumat");
assert(op.rezumat!.aprobate.join() === "Trimite raportul", "rezumat aprobate");
assert(op.rezumat!.amanate.join() === "Șterge arhiva", "rezumat amânate");
assert(op.rezumat!.respinse.join() === "Reprogramează", "rezumat respinse");
assert(op.rezumat!.ramaseNedecise.join() === "Confirmă livrarea", "rezumat rămase");

// După oprire nu se mai decide; coadă goală refuzată
assert(!decide(op.stare, "aproba", 10000).acceptata, "inactiv: decizie refuzată");
const gol = porneste([], 1000);
assert(gol.pornit && curent(gol.stare) === null, "coadă goală pornită, fără curent");
assert(!decide(gol.stare, "aproba", 2000).acceptata, "coadă goală: decizie refuzată");
assert(opreste(gol.stare, 3000).rezumat!.ramaseNedecise.length === 0, "rezumat gol corect");

console.log(`glove-mode: ${n}/${n} teste trecute`);
