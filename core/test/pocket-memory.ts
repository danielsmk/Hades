import assert from "./assert-shim.ts";
import { cautaInSnapshot, creeazaSnapshot, verificaSnapshot } from "../src/pocket-memory.ts";

let n = 0;
const v = (cond: unknown, mesaj: string) => { assert.ok(cond, mesaj); n++; };

const ZI = 24 * 60 * 60 * 1000;
const acum = 1_800_000_000_000;
const cheie = "cheie-de-test-injectata";
const fapte = [
  { id: "f1", text: "Lord preferă răspunsuri scurte în română", sursa: "MEMORY.md", dataMs: acum - ZI },
  { id: "f2", text: "Programul de ture nu e cunoscut", sursa: "chat", dataMs: acum - 90 * ZI },
  { id: "f3", text: "Română cu termeni tehnici în engleză", sursa: "USER.md", dataMs: acum - 2 * ZI },
];

const snap = await creeazaSnapshot(fapte, cheie, acum);
v(snap.semnatura.length === 64, "semnătură HMAC-SHA256 hex");
v((await verificaSnapshot(snap, cheie)).valid, "semnătură validă verificată");
v(!(await verificaSnapshot(snap, "alta-cheie")).valid, "cheie greșită = invalid");

// Fapt modificat după semnare: refuz total, fără rezultate.
const falsificat = { ...snap, fapte: snap.fapte.map((f) => f.id === "f1" ? { ...f, text: "altceva" } : f) };
const refuz = await cautaInSnapshot(falsificat, cheie, "română", acum);
v(!refuz.ok && refuz.motiv === "semnatura-invalida" && refuz.rezultate.length === 0, "semnătură invalidă = refuz");

// Căutare cu diacritice normalizate, sursă+dăță, sortare după scor.
const rez = await cautaInSnapshot(snap, cheie, "romana", acum);
v(rez.ok && rez.rezultate.length === 2, "căutare fără diacritice găsește faptele");
v(rez.rezultate.every((r) => r.sursa && r.dataMs > 0), "rezultate cu sursă și dată");
v(rez.rezultate[0].stare === "proaspat", "fapt recent = proaspăt");

// Stale după vârstă (prag implicit 30 zile).
const vechi = await cautaInSnapshot(snap, cheie, "ture", acum);
v(vechi.rezultate[0]?.stare === "stale", "fapt de 90 zile = stale");
const pragMic = await cautaInSnapshot(snap, cheie, "română", acum, { varstaStaleMs: ZI / 2 });
v(pragMic.rezultate.every((r) => r.stare === "stale"), "prag stale injectat respectat");

// Interogare goală / fără potriviri.
v(!(await cautaInSnapshot(snap, cheie, "  ", acum)).ok, "interogare goală refuzată");
v((await cautaInSnapshot(snap, cheie, "inexistent", acum)).rezultate.length === 0, "fără potriviri = listă goală");

// Validări la creare.
await assert.rejects(creeazaSnapshot([], cheie, acum)); n++;
await assert.rejects(creeazaSnapshot(fapte, "", acum)); n++;
await assert.rejects(creeazaSnapshot([{ id: "x", text: "t", sursa: "", dataMs: acum }], cheie, acum)); n++;

console.log(`OK pocket-memory: ${n} verificări`);
