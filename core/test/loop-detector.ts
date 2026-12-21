import { creeazăDetectorBuclă, semnăturăEveniment } from "../src/loop-detector.ts";
let trecute = 0, total = 0;
const verifică = (nume: string, cond: boolean) => { total++; if (cond) trecute++; else console.error(`✗ ${nume}`); };
const aruncă = (nume: string, fn: () => unknown) => { try { fn(); verifică(nume, false); } catch { verifică(nume, true); } };

const ev = { unealtă: "read_file", argumente: { cale: "a.ts" }, eroare: "ENOENT", fișier: "a.ts" };
verifică("semnătură stabilă la ordinea cheilor",
  semnăturăEveniment({ unealtă: "t", argumente: { a: 1, b: 2 } }) ===
  semnăturăEveniment({ unealtă: "t", argumente: { b: 2, a: 1 } }));
verifică("argumente diferite = semnătură diferită",
  semnăturăEveniment(ev) !== semnăturăEveniment({ ...ev, argumente: { cale: "b.ts" } }));

const d = creeazăDetectorBuclă({ acum: () => 1000 });
verifică("1-a repetare: neînghețat", d.observă(ev).înghețat === false);
const s2 = d.observă(ev);
verifică("2-a repetare: atenție 2/3", !s2.înghețat && s2.repetări === 2 && s2.etichetă.includes("2/3"));
const s3 = d.observă(ev);
verifică("3-a repetare: înghețat", s3.înghețat === true);
verifică("raport buclă complet", s3.raport?.unealtă === "read_file" && s3.raport?.eroare === "ENOENT" && s3.raport?.fișier === "a.ts" && s3.raport.sugestie.length > 0);
verifică("rămâne înghețat la evenimente noi", d.observă({ unealtă: "altceva" }).înghețat === true);
const resetat = d.marcheazăProgres();
verifică("progresul resetează", !resetat.înghețat && resetat.repetări === 0 && resetat.raport === null);

// Progres între repetări rupe bucla
d.observă(ev); d.observă(ev);
verifică("progres în eveniment resetează", d.observă({ ...ev, progres: true }).repetări === 0);
verifică("după reset, 1 repetare nu îngheață", d.observă(ev).înghețat === false);

// Semnătură nouă repornește contorul (nu adună drumuri diferite)
d.observă(ev);
const alt = d.observă({ unealtă: "write_file", argumente: { cale: "a.ts" } });
verifică("semnătură nouă: contor 1", alt.repetări === 1 && !alt.înghețat);

aruncă("eveniment fără unealtă refuzat", () => d.observă({ unealtă: " " }));
aruncă("prag invalid refuzat", () => creeazăDetectorBuclă({ prag: 1 }));

console.log(`loop-detector: ${trecute}/${total}`);
if (trecute !== total) process.exit(1);
