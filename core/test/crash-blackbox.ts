import { CutieNeagraCrash, REDACTAT } from "../src/crash-blackbox.ts";
import { verifica, egal, raport } from "./harness.ts";

// Buffer circular: păstrează doar ultimele N
const cutie = new CutieNeagraCrash(3);
for (let i = 1; i <= 5; i++)
  verifica(cutie.inregistreaza({ tip: `eveniment-${i}`, laMs: i * 1000 }),
    `înregistrat ${i}`);
egal(cutie.evenimente().length, 3, "bufferul e mărginit la capacitate");
egal(cutie.evenimente()[0]?.tip, "eveniment-3", "cele mai vechi ies primele");
egal(cutie.evenimente()[2]?.tip, "eveniment-5", "ultimul e cel mai recent");

// Redactare: fără conținut de mesaje, fără secrete, inclusiv imbricat
const cutie2 = new CutieNeagraCrash(10);
cutie2.inregistreaza({
  tip: "eroare-retea", laMs: 1000,
  detalii: {
    cod: 503, mesaj: "textul privat al utilizatorului",
    token: "abc123", imbricat: { api_key: "cheie", stare: "ok" },
    antet: "Bearer xyz-secret",
  },
});
const ev = cutie2.evenimente()[0]!;
egal(ev.detalii.cod, 503, "câmpurile nesensibile rămân");
egal(ev.detalii.mesaj, REDACTAT, "conținutul mesajului e redactat");
egal(ev.detalii.token, REDACTAT, "tokenul e redactat");
egal((ev.detalii.imbricat as Record<string, unknown>).api_key, REDACTAT,
  "secretul imbricat e redactat");
egal((ev.detalii.imbricat as Record<string, unknown>).stare, "ok",
  "câmpul imbricat nesensibil rămâne");
egal(ev.detalii.antet, REDACTAT, "valoarea Bearer e redactată");
verifica(!JSON.stringify(cutie2.evenimente()).includes("privat"),
  "niciun conținut privat în buffer");

// Evenimente invalide respinse
egal(cutie2.inregistreaza({ tip: "", laMs: 1 }), false, "tip gol respins");
egal(cutie2.inregistreaza({ tip: "x", laMs: Number.NaN }), false,
  "timp invalid respins");

// Raport la repornire: doar după oprire necurată
const raportCrash = cutie2.raportLaRepornire(2000);
verifica(raportCrash, "oprire necurată = raport pregătit");
egal(raportCrash?.necesitaConsimtamant, true, "raportul cere consimțământ");
cutie2.marcheazaOprireCurata();
egal(cutie2.raportLaRepornire(3000), undefined,
  "oprire curată = niciun raport");
egal(new CutieNeagraCrash().raportLaRepornire(1), undefined,
  "cutie goală = niciun raport");

// Trimitere doar la tap (consimțământ explicit)
const cutie3 = new CutieNeagraCrash(5);
cutie3.inregistreaza({ tip: "crash", laMs: 10 });
const rap3 = cutie3.raportLaRepornire(20);
egal(cutie3.pregatesteTrimitere(rap3, false).pregatit, false,
  "fără consimțământ = refuzat");
egal(cutie3.pregatesteTrimitere(undefined, true).pregatit, false,
  "fără raport = refuzat");
const gata = cutie3.pregatesteTrimitere(rap3, true);
egal(gata.pregatit, true, "cu consimțământ explicit = pregătit");

// Snapshot: dus-întors, cu redactare reaplicată la import
const snapshot = cutie3.exportaSnapshot();
const restaurata = CutieNeagraCrash.importaSnapshot(snapshot);
egal(restaurata.evenimente().length, 1, "snapshotul restaurează evenimentele");
verifica(restaurata.raportLaRepornire(30), "oprire necurată păstrată în snapshot");
const otravit = JSON.stringify({
  capacitate: 5, oprireCurata: false,
  evenimente: [{ tip: "x", laMs: 1, detalii: { password: "parola123" } }],
});
const importata = CutieNeagraCrash.importaSnapshot(otravit);
verifica(!JSON.stringify(importata.evenimente()).includes("parola123"),
  "importul redactează din nou secretele");
egal(CutieNeagraCrash.importaSnapshot("nu e json").evenimente().length, 0,
  "snapshot invalid = cutie goală (fail-closed)");

raport("crash-blackbox");
