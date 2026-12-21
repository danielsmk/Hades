import { creeazăCompactator } from "../src/compaction-receipt.ts";
let trecute = 0, total = 0;
const verifică = (nume: string, cond: boolean) => { total++; if (cond) trecute++; else console.error(`✗ ${nume}`); };
const aruncă = (nume: string, fn: () => unknown) => { try { fn(); verifică(nume, false); } catch { verifică(nume, true); } };

const c = creeazăCompactator({ acum: () => Date.parse("2026-12-21T10:00:00Z") });
const chitanță = c.compactează([
  { id: "regula-1", fel: "regulă", conținut: "Niciun mesaj extern fără aprobare.", soartă: "păstrat" },
  { id: "chat-1", fel: "text", conținut: "discuție lungă despre vreme", soartă: "rezumat", rezumat: "vreme bună" },
  { id: "zgomot-1", fel: "text", conținut: "ok ok ok", soartă: "aruncat" },
  { id: "numar-1", fel: "număr", conținut: "833/833 teste", soartă: "rezumat", rezumat: "833/833", marcatPentruCădere: true },
]);
verifică("numărători corecte", chitanță.total === 4 && chitanță.păstrate === 1 && chitanță.rezumate === 2 && chitanță.aruncate === 1);
verifică("protejat căzut cu marcaj numărat", chitanță.protejateCăzuteCuMarcaj === 1);
verifică("etichetă RO", chitanță.etichetă.includes("păstrate") && chitanță.etichetă.includes("marcaj"));
verifică("hash per fragment", chitanță.linii.every((l) => /^[0-9a-f]{64}$/.test(l.hashConținut)));
verifică("restaurare fragment aruncat", c.restaurează("zgomot-1") === "ok ok ok");
verifică("restaurare fragment rezumat (originalul)", c.restaurează("chat-1") === "discuție lungă despre vreme");
aruncă("restaurare id necunoscut", () => c.restaurează("nu-există"));

// Protejate fără marcaj: refuz total, nimic arhivat (fail-closed)
aruncă("regulă aruncată fără marcaj refuzată", () =>
  c.compactează([{ id: "r2", fel: "regulă", conținut: "x", soartă: "aruncat" }]));
aruncă("decizie rezumată fără marcaj refuzată", () =>
  c.compactează([{ id: "d2", fel: "decizie", conținut: "x", soartă: "rezumat", rezumat: "y" }]));
aruncă("număr aruncat fără marcaj refuzat", () =>
  c.compactează([{ id: "n2", fel: "număr", conținut: "42", soartă: "aruncat" }]));
aruncă("fragmentul refuzat nu e restaurabil", () => c.restaurează("r2"));
verifică("refuzurile n-au adăugat chitanțe", c.chitanțe().length === 1);

// Validări
aruncă("rezumat lipsă refuzat", () =>
  c.compactează([{ id: "t9", fel: "text", conținut: "x", soartă: "rezumat" }]));
aruncă("id duplicat refuzat", () =>
  c.compactează([{ id: "regula-1", fel: "text", conținut: "x", soartă: "păstrat" }]));
aruncă("listă goală refuzată", () => c.compactează([]));

console.log(`compaction-receipt: ${trecute}/${total}`);
if (trecute !== total) process.exit(1);
