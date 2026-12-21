import { scaneazaLipire, alegeOptiune, entropieShannon } from "../src/paste-guard.ts";

let n = 0;
function assert(cond: boolean, mesaj: string): void {
  n += 1;
  if (!cond) throw new Error(`EȘEC: ${mesaj}`);
}

// Text curat: sigur, original permis
const curat = scaneazaLipire("salut, ne vedem mâine la birou pentru raport");
assert(curat.sigur && curat.constatari.length === 0, "text curat sigur");
assert(curat.optiuni.includes("trimite-original"), "curat: opțiune original");
const dCurat = alegeOptiune(curat, "trimite-original");
assert(dCurat.permis && dCurat.textDeTrimis!.includes("salut"), "curat trimis ca atare");

// Cheie API: mascată, secret absent din tot output-ul, opțiuni restrânse
const secret = "sk-1234567890abcdefghij";
const r = scaneazaLipire(`uite cheia ${secret} folosește-o`);
assert(!r.sigur && r.constatari.length === 1, "cheie găsită la lipire");
assert(!JSON.stringify(r).includes(secret), "secretul nu e în output");
assert(r.textMascat!.includes("[CHEIE API MASCATĂ]"), "mască aplicată");
assert(r.optiuni.join() === "trimite-mascat,formular-securizat,anuleaza", "doar 3 opțiuni sigure");

// Originalul cu secret: refuzat chiar dacă e cerut
const dOrig = alegeOptiune(r, "trimite-original");
assert(!dOrig.permis && dOrig.textDeTrimis === null, "original cu secret refuzat");

const dMascat = alegeOptiune(r, "trimite-mascat");
assert(dMascat.permis && !dMascat.textDeTrimis!.includes(secret), "mascat trimis fără secret");
const dForm = alegeOptiune(r, "formular-securizat");
assert(dForm.permis && dForm.textDeTrimis === null, "formular securizat: nimic în chat");
const dAnul = alegeOptiune(r, "anuleaza");
assert(dAnul.permis && dAnul.textDeTrimis === null, "anulare: nimic trimis");

// Parolă atribuită + Bearer + JWT + cheie privată
assert(scaneazaLipire("password=hunter2secret").constatari[0]?.tip === "parola", "parolă atribuită");
assert(!JSON.stringify(scaneazaLipire("password=hunter2secret")).includes("hunter2secret"), "parola absentă");
assert(scaneazaLipire("Authorization: Bearer abcdef1234567890").constatari.some((c) => c.tip === "token"), "Bearer găsit");
const jwt = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJVadQssw5c";
assert(scaneazaLipire(jwt).constatari.some((c) => c.tip === "token"), "JWT găsit");
assert(!JSON.stringify(scaneazaLipire(jwt)).includes("SflKxw"), "JWT absent din output");
const pem = "-----BEGIN PRIVATE KEY-----\nMIIBVwIBADANBg==\n-----END PRIVATE KEY-----";
assert(scaneazaLipire(pem).constatari.some((c) => c.tip === "cheie-privata"), "cheie privată găsită");

// Entropie: șir aleatoriu lung prins; cuvânt lung și hash hex lăsate în pace
const aleatoriu = "aB3xK9mQ7zR2wP8vN4jL6sT1";
assert(scaneazaLipire(`cod: ${aleatoriu}`).constatari.some((c) => c.tip === "entropie-mare"), "entropie mare prinsă");
assert(!JSON.stringify(scaneazaLipire(aleatoriu)).includes(aleatoriu), "șirul aleatoriu absent din output");
assert(scaneazaLipire("acestaesteuncuvantfoartelung").sigur, "cuvânt lung obișnuit sigur");
assert(scaneazaLipire("commit da39a3ee5e6b4b0d3255bfef95601890afd80709").sigur, "hash hex plauzibil sigur");
assert(entropieShannon("aaaa") === 0 && entropieShannon("ab") === 1, "entropie Shannon corectă");

// IBAN + card Luhn
assert(scaneazaLipire("DE89370400440532013000").constatari.some((c) => c.tip === "iban"), "IBAN prins");
assert(scaneazaLipire("4242 4242 4242 4242").constatari.some((c) => c.tip === "card"), "card prins");
assert(scaneazaLipire("4242 4242 4242 4241").sigur, "card Luhn invalid ignorat");

// Fail-closed: gol, non-text, binar, prea mare
for (const intrare of ["", null, 42, "a\0b", "a".repeat(100001)]) {
  const b = scaneazaLipire(intrare);
  assert(b.blocat && !b.sigur && b.optiuni.join() === "anuleaza", "intrare invalidă blocată");
  assert(!alegeOptiune(b, "trimite-mascat").permis, "blocat: nici mascat nu pleacă");
}

console.log(`paste-guard: ${n}/${n} teste trecute`);
