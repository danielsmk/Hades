import { scaneazaText, scaneazaFisier, decizieTrimitere, luhnValid } from "../src/redaction-shield.ts";

let n = 0;
function assert(cond: boolean, mesaj: string): void {
  n += 1;
  if (!cond) throw new Error(`EȘEC: ${mesaj}`);
}

// Secrete de bază: găsite, mascate, absente din tot rezultatul
const secret = "sk-1234567890abcdefghij";
const r1 = scaneazaText(`cheia e ${secret} te rog nu o trimite`);
assert(r1.constatari.length === 1 && r1.constatari[0].tip === "cheie-api", "cheie API găsită");
assert(!JSON.stringify(r1).includes(secret), "secretul nu e nicăieri în rezultat");
assert(r1.textMascat!.includes("[CHEIE API MASCATĂ]"), "mască în text");
assert(r1.necesitaAprobareExacta && r1.originalulPoatePleca === false, "flag aprobare exactă");
assert(r1.previzualizare.inainte!.includes("ascuns") && !r1.previzualizare.inainte!.includes(secret), "previzualizare înainte fără secret");
assert(r1.previzualizare.dupa === r1.textMascat, "previzualizare după = text mascat");

// Parolă atribuită: eticheta rămâne, valoarea pleacă
const r2 = scaneazaText("parola: hunter2secret si gata");
assert(r2.textMascat!.startsWith("parola") && !r2.textMascat!.includes("hunter2secret"), "parolă mascată, etichetă păstrată");
assert(!JSON.stringify(r2).includes("hunter2secret"), "parola absentă din rezultat");

// Email + telefon + nume cunoscut + locație + notificare
const text = [
  "[WhatsApp] Ion: ne vedem mâine",
  "scrie-mi la ion.popescu@exemplu.ro sau 0722 123 456",
  "locație: Strada Florilor nr. 12, Berlin",
  "vorbește cu Maria Ionescu despre asta",
].join("\n");
const r3 = scaneazaText(text, { numeCunoscute: ["Maria Ionescu"] });
const tipuri = new Set(r3.constatari.map((c) => c.tip));
assert(tipuri.has("notificare"), "notificare găsită");
assert(tipuri.has("email") && tipuri.has("telefon"), "email+telefon găsite");
assert(tipuri.has("locatie"), "locație găsită");
assert(tipuri.has("nume"), "nume cunoscut găsit");
for (const scurs of ["ion.popescu@exemplu.ro", "0722", "Florilor", "Maria Ionescu", "ne vedem"]) {
  assert(!JSON.stringify(r3).includes(scurs), `„${scurs}" nu apare în rezultat`);
}

// Coordonate GPS, IBAN, card Luhn
assert(scaneazaText("sunt la 52.6543, 9.8391 acum").constatari.some((c) => c.tip === "locatie"), "coordonate găsite");
assert(scaneazaText("IBAN DE89370400440532013000").constatari.some((c) => c.tip === "iban"), "IBAN găsit");
assert(luhnValid("4242 4242 4242 4242") && !luhnValid("4242 4242 4242 4241"), "Luhn corect");
assert(scaneazaText("card 4242 4242 4242 4242").constatari.some((c) => c.tip === "card"), "card valid găsit");
assert(!scaneazaText("număr 4242 4242 4242 4241").constatari.some((c) => c.tip === "card"), "card invalid Luhn ignorat");

// Nume cu titlu fără listă
assert(scaneazaText("a sunat domnul Popescu ieri").constatari.some((c) => c.tip === "nume"), "nume cu titlu găsit");

// Text curat: fără constatări, original permis
const curat = scaneazaText("ne vedem mâine la cafea, fără secrete");
assert(curat.constatari.length === 0 && !curat.necesitaAprobareExacta, "text curat fără constatări");
assert(decizieTrimitere(curat, false).originalPermis, "curat: original permis");

// Decizie: original doar cu aprobare exactă
assert(!decizieTrimitere(r1, false).originalPermis, "fără aprobare: original blocat");
assert(decizieTrimitere(r1, false).mascatPermis, "fără aprobare: mascat permis");
assert(decizieTrimitere(r1, true).originalPermis, "cu aprobare exactă: original permis");

// Fail-closed: binar, non-text, prea mare
assert(scaneazaText("abc\0def").blocat, "binar blocat");
assert(scaneazaText(42).blocat && scaneazaText(null).blocat, "non-text blocat");
assert(scaneazaText("a".repeat(200001)).blocat, "prea mare blocat");
assert(!decizieTrimitere(scaneazaText("a\0b"), true).mascatPermis, "blocat complet nici cu aprobare");

// Fișiere: sensibil după extensie/nume, nume mascat
assert(scaneazaFisier(".env", "X=1").blocat, ".env blocat");
assert(scaneazaFisier("id_rsa", "orice").blocat, "id_rsa blocat");
assert(scaneazaFisier("cheie.pem", "orice").blocat, ".pem blocat");
const f = scaneazaFisier("raport-ion.popescu@exemplu.ro.txt", "text curat");
assert(!f.blocat && !f.numeFisierMascat!.includes("ion.popescu"), "numele fișierului mascat");
assert(scaneazaFisier("", "x").blocat, "nume gol blocat");

// Suprapuneri: parola cu cheie API înăuntru = o singură constatare
const sup = scaneazaText(`token: ${secret}`);
assert(sup.constatari.length === 1, "suprapunere rezolvată la o constatare");
assert(!JSON.stringify(sup).includes(secret), "suprapunere fără scurgere");

console.log(`redaction-shield: ${n}/${n} teste trecute`);
