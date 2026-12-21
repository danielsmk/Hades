import assert from "./assert-shim.ts";
import { EXPIRARE_MS, creeazaPunteClipboard, scaneazaSecrete } from "../src/clipboard-bridge.ts";

let n = 0;
const v = (cond: unknown, mesaj: string) => { assert.ok(cond, mesaj); n++; };

const punte = creeazaPunteClipboard();
const t0 = 1_800_000_000_000;

// Card simplu: citibil în 60s, expirat după, cu chitanță, nimic stocat.
const c1 = punte.creeazaCard("text simplu de copiat", t0);
v(c1.ok && c1.card!.expiraLa === t0 + EXPIRARE_MS, "expirare 60s setată");
v(punte.citeste(c1.card!.id, t0 + 59_000).continut === "text simplu de copiat", "citibil înainte de expirare");
const dupa = punte.citeste(c1.card!.id, t0 + EXPIRARE_MS);
v(!dupa.ok && dupa.chitanta?.continutSters === true, "expirat cu chitanță");
v(punte.numarCarduriActive(t0 + EXPIRARE_MS) === 0, "nimic stocat după expirare");
v(!punte.citeste(c1.card!.id, t0 + EXPIRARE_MS + 1).ok, "rămâne inexistent");

// Secrete mascate: nici previziunea, nici citirea nu le arată.
const secret = "parola=SuperSecret123 token: abcdefghij";
const c2 = punte.creeazaCard(secret, t0);
v(c2.card!.contineSecrete, "secrete detectate");
v(!c2.card!.previziune.includes("SuperSecret123"), "previziune fără parolă");
v(!c2.card!.previziune.includes("abcdefghij"), "previziune fără token");
const citit2 = punte.citeste(c2.card!.id, t0 + 1000);
v(citit2.ok && !citit2.continut!.includes("SuperSecret123"), "citirea nu expune secretul");
v(citit2.continut!.includes("parola="), "eticheta rămâne, valoarea mascată");

// JWT și Bearer mascate.
const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.semnatura123";
v(!scaneazaSecrete(`auth ${jwt}`).textMascat.includes(jwt), "JWT mascat");
v(!scaneazaSecrete("Bearer abc123def456").textMascat.includes("abc123def456"), "Bearer mascat");
v(scaneazaSecrete("text curat").tipuri.length === 0, "text curat fără tipuri");

// Măturare expirare: chitanțe pentru toate cardurile expirate.
const c3 = punte.creeazaCard("alt text", t0);
const chitante = punte.expira(t0 + EXPIRARE_MS);
v(chitante.length === 2 && chitante.every((c) => c.motiv === "expirare-60s"), "chitanțe la măturare");
v(punte.numarCarduriActive(t0 + EXPIRARE_MS) === 0, "gol după măturare");
void c3;

// Ștergere manuală cu chitanță; text gol respins.
const c4 = punte.creeazaCard("de șters", t0);
v(punte.sterge(c4.card!.id, t0 + 1)?.motiv === "sters-manual", "ștergere manuală cu chitanță");
v(!punte.creeazaCard("   ", t0).ok, "text gol respins");

console.log(`OK clipboard-bridge: ${n} verificări`);
