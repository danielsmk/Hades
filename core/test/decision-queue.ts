import {
  creeazaCoada, adaugaDecizie, cardActiv, deciziiParcate,
  rezolvaDecizie, amanaDecizie,
} from "../src/decision-queue.ts";
import { verifica, egal, raport } from "./harness.ts";

const T0 = 1_000_000;
let coada = creeazaCoada();
egal(cardActiv(coada, T0), undefined, "coadă goală = niciun card activ");

// Ordonare după misiuni deblocate, apoi vechime
for (const d of [
  { id: "a", titlu: "A", misiuniDeblocate: 1, creatLaMs: T0 },
  { id: "b", titlu: "B", misiuniDeblocate: ["m1", "m2", "m3"], creatLaMs: T0 + 10 },
  { id: "c", titlu: "C", misiuniDeblocate: 3, creatLaMs: T0 + 5 },
]) {
  const r = adaugaDecizie(coada, d);
  verifica(r.ok, `adăugată ${d.id}`);
  if (r.ok) coada = r.coada;
}
egal(cardActiv(coada, T0 + 100)?.id, "c",
  "egalitate la 3 misiuni: cea mai veche (c) e activă");
egal(cardActiv(coada, T0 + 100)?.notifica, true, "cardul activ poate notifica");

// Restul parcate vizibil, fără nagging
const parcate = deciziiParcate(coada, T0 + 100);
egal(parcate.length, 2, "două decizii parcate vizibile");
verifica(parcate.every((p) => p.notifica === false), "parcate fără nagging");
verifica(parcate.every((p) => p.eticheta === "Decizie parcată"), "etichete parcate");

// Doar cardul activ se rezolvă/amână
egal(rezolvaDecizie(coada, "b", T0 + 100).ok, false,
  "rezolvarea unei parcate = refuzată");
egal(amanaDecizie(coada, "b", T0 + 100, 60_000).ok, false,
  "amânarea unei parcate = refuzată");

// Amânare explicită: următoarea devine activă, amânata rămâne vizibilă
let r = amanaDecizie(coada, "c", T0 + 100, 3_600_000, "aștept răspuns");
verifica(r.ok, "amânarea cardului activ reușește");
if (r.ok) coada = r.coada;
egal(cardActiv(coada, T0 + 200)?.id, "b", "după amânare, b devine activă");
const parcate2 = deciziiParcate(coada, T0 + 200);
const cParcata = parcate2.find((p) => p.id === "c");
verifica(cParcata?.motivParcare?.includes("aștept răspuns"),
  "motivul amânării e vizibil pe cardul parcat");
egal(cParcata?.notifica, false, "amânata nu face nagging");

// După expirarea amânării, c revine în competiție (fără notificare forțată)
egal(cardActiv(coada, T0 + 100 + 3_600_000)?.id, "c",
  "după amânare, c e din nou eligibilă și activă");

// Rezolvare: următoarea preia
r = rezolvaDecizie(coada, "c", T0 + 100 + 3_600_000);
verifica(r.ok, "rezolvarea cardului activ reușește");
if (r.ok) coada = r.coada;
egal(cardActiv(coada, T0 + 100 + 3_600_000)?.id, "b", "b preia după rezolvare");
verifica(!deciziiParcate(coada, T0).some((p) => p.id === "c"),
  "decizia rezolvată nu mai apare parcată");

// Duplicate și date invalide respinse
egal(adaugaDecizie(coada,
  { id: "b", titlu: "B2", misiuniDeblocate: 9, creatLaMs: T0 }).ok, false,
  "id duplicat nerezolvat = respins");
egal(adaugaDecizie(coada,
  { id: "x", titlu: "", misiuniDeblocate: 1, creatLaMs: T0 }).ok, false,
  "titlu gol = respins");
egal(adaugaDecizie(coada,
  { id: "x", titlu: "X", misiuniDeblocate: -1, creatLaMs: T0 }).ok, false,
  "misiuni negative = respins");

// Amânare cu durată invalidă; timp necunoscut = nimic activ
const activId = cardActiv(coada, T0)?.id ?? "";
egal(amanaDecizie(coada, activId, T0, 0).ok, false, "durată zero = refuzată");
egal(cardActiv(coada, Number.NaN), undefined, "timp necunoscut = niciun card activ");

raport("decision-queue");
