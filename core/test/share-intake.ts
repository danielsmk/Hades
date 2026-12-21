import {
  stareInitiala, primeste, curataUrl, numeSursa, cheieContinut, MAX_CARDURI,
} from "../src/share-intake.ts";

let n = 0;
function assert(cond: boolean, mesaj: string): void {
  n += 1;
  if (!cond) throw new Error(`EȘEC: ${mesaj}`);
}

// Sursa citibilă / necunoscută / goală
assert(numeSursa("com.instagram.android") === "Instagram", "sursă cunoscută");
assert(numeSursa("com.exemplu.app") === "com.exemplu.app", "sursă necunoscută = pachetul");
assert(numeSursa("") === "necunoscută", "sursă goală numită cinstit");

// Curățare URL: tracking scos, restul păstrat, scheme periculoase refuzate
assert(curataUrl("https://exemplu.ro/a?utm_source=x&id=7#frag") === "https://exemplu.ro/a?id=7",
  "utm + fragment scoase, id păstrat");
assert(curataUrl("javascript:alert(1)") === null, "javascript: refuzat");
assert(curataUrl("nu e url") === null, "URL invalid = null");
assert(curataUrl("") === null, "gol = null");

// Primire simplă cu URL în text (cum trimit app-urile reale)
const r1 = primeste(stareInitiala(), {
  pachetSursa: "com.instagram.android",
  text: "Uite reelul https://instagram.com/reel/ABC/?igshid=xyz",
}, 1000);
assert(r1.acceptat && !r1.duplicat, "primire acceptată");
assert(r1.card?.sursa === "Instagram", "card cu sursă");
assert(r1.card?.url === "https://instagram.com/reel/ABC/", "URL extras + curățat");
assert(r1.card?.text === "Uite reelul", "text fără URL duplicat");
assert(r1.card?.primitDeOri === 1, "prima primire");

// Duplicat: același conținut, alt tracking → același card, contor crescut
const r2 = primeste(r1.stare, {
  pachetSursa: "com.android.chrome",
  text: "Uite reelul",
  url: "https://instagram.com/reel/ABC/?utm_medium=share",
}, 2000);
assert(r2.acceptat && r2.duplicat, "duplicat detectat peste tracking diferit");
assert(r2.stare.carduri.length === 1, "tot un singur card");
assert(r2.card?.primitDeOri === 2, "contor duplicat");
assert(r2.card?.primitLaMs === 1000, "ora primei primiri păstrată");

// Conținut diferit = card nou, cel mai nou primul
const r3 = primeste(r2.stare, { pachetSursa: "org.telegram.messenger", text: "altceva" }, 3000);
assert(!r3.duplicat && r3.stare.carduri.length === 2, "card nou");
assert(r3.stare.carduri[0].text === "altceva", "cel mai nou primul");

// Refuzuri: gol, timp invalid, secret (nestocat nicăieri)
assert(!primeste(stareInitiala(), { pachetSursa: "x", text: "  " }, 1000).acceptat, "gol refuzat");
assert(!primeste(stareInitiala(), { pachetSursa: "x", text: "ok" }, NaN).acceptat, "timp invalid refuzat");
const secret = primeste(stareInitiala(), {
  pachetSursa: "com.android.chrome",
  text: "cheia e sk-1234567890abcdefghij",
}, 1000);
assert(!secret.acceptat && secret.stare.carduri.length === 0, "secret refuzat și nestocat");
assert(secret.motiv.includes("secret"), "motivul refuzului numit");
assert(!primeste(stareInitiala(), { pachetSursa: "x", text: "password: hunter2" }, 1000).acceptat,
  "parolă în text refuzată");

// Plafon de carduri: cele vechi cad, numărul rămâne mărginit
let s = stareInitiala();
for (let i = 0; i < MAX_CARDURI + 5; i++) {
  s = primeste(s, { pachetSursa: "x", text: `card ${i}` }, 1000 + i).stare;
}
assert(s.carduri.length === MAX_CARDURI, "plafon respectat");
assert(s.carduri[0].text === `card ${MAX_CARDURI + 4}`, "cel mai nou păstrat");

// Cheia de dedup: stabilă la spații/caz, diferită la conținut diferit
assert(cheieContinut("Salut  Lume", null) === cheieContinut("salut lume", null),
  "cheie insensibilă la spații și caz");
assert(cheieContinut("a", null) !== cheieContinut("b", null), "chei diferite");

console.log(`share-intake: ${n}/${n} PASS`);
