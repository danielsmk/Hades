// Scut de redactare: scanează text/fișiere pentru secrete, nume, locație și
// notificări (tipare), propune mascare cu previzualizare înainte/după.
// Originalul nu pleacă din modul: rezultatul nu conține valorile găsite, iar
// trimiterea originalului cere aprobare exactă (flag). Fără dependențe.
// Limite declarate: tipare, nu înțelegere — nume ne-listate fără titlu și
// secrete fără formă cunoscută pot scăpa; previzualizarea „înainte" e deja
// ascunsă pe tipuri, ca secretul să nu apară nici în rezultat.

export type TipConstatare =
  | "cheie-privata" | "cheie-api" | "token" | "parola" | "iban" | "card"
  | "email" | "telefon" | "nume" | "locatie" | "notificare";

export type Severitate = "mica" | "medie" | "mare" | "critica";

export interface Constatare {
  tip: TipConstatare;
  eticheta: string;
  severitate: Severitate;
  pozitieStart: number;
  lungime: number;
  masca: string;
  // Niciodată valoarea originală.
}

export interface RezultatScanare {
  blocat: boolean; // fail-closed: binar, prea mare, fișier sensibil, intrare invalidă
  eticheta: string;
  constatari: Constatare[];
  textMascat: string | null;
  previzualizare: { inainte: string | null; dupa: string | null };
  necesitaAprobareExacta: boolean;
  originalulPoatePleca: false; // din acest modul, niciodată
}

export interface OptiuniScanare {
  numeCunoscute?: string[];
}

const LIMITA_CARACTERE = 200_000;
const RANG: Record<Severitate, number> = { mica: 0, medie: 1, mare: 2, critica: 3 };

interface Tipar {
  tip: TipConstatare;
  eticheta: string;
  severitate: Severitate;
  masca: string;
  regex: RegExp;
  /** Dacă e setat, grupul 1 e eticheta păstrată, grupul 2 e valoarea ascunsă. */
  pastreazaEticheta?: boolean;
  filtru?: (valoare: string) => boolean;
}

const cifre = (s: string): string => s.replace(/\D/g, "");

export function luhnValid(s: string): boolean {
  const d = cifre(s);
  if (d.length < 13 || d.length > 19) return false;
  let suma = 0;
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i]);
    if (i % 2 === 1) { n *= 2; if (n > 9) n -= 9; }
    suma += n;
  }
  return suma % 10 === 0;
}

const TIPARE: Tipar[] = [
  { tip: "cheie-privata", eticheta: "Cheie privată", severitate: "critica", masca: "[CHEIE PRIVATĂ MASCATĂ]",
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { tip: "token", eticheta: "Token Bearer", severitate: "critica", masca: "[TOKEN MASCAT]",
    regex: /\bBearer\s+([A-Za-z0-9._\-]{8,})/g, pastreazaEticheta: false },
  { tip: "cheie-api", eticheta: "Cheie API", severitate: "critica", masca: "[CHEIE API MASCATĂ]",
    regex: /\b(?:sk-[A-Za-z0-9_\-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9\-]{10,}|AIza[A-Za-z0-9_\-]{20,})\b/g },
  { tip: "token", eticheta: "Token JWT", severitate: "mare", masca: "[TOKEN MASCAT]",
    regex: /\beyJ[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\b/g },
  { tip: "parola", eticheta: "Parolă/secret atribuit", severitate: "critica", masca: "[SECRET MASCAT]",
    regex: /\b(parola|parolă|password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*(\S+)/gi, pastreazaEticheta: true },
  { tip: "iban", eticheta: "IBAN", severitate: "mare", masca: "[IBAN MASCAT]",
    regex: /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,3})?\b/g,
    filtru: (v) => { const c = v.replace(/\s/g, ""); return c.length >= 15 && c.length <= 34; } },
  { tip: "card", eticheta: "Număr de card", severitate: "mare", masca: "[CARD MASCAT]",
    regex: /\b(?:\d[ -]?){12,18}\d\b/g, filtru: luhnValid },
  { tip: "email", eticheta: "Adresă de email", severitate: "medie", masca: "[EMAIL MASCAT]",
    regex: /\b[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}\b/g },
  { tip: "telefon", eticheta: "Număr de telefon", severitate: "medie", masca: "[TELEFON MASCAT]",
    regex: /(?:\+\d{1,3}[\s\-]?\d[\d\s\-]{7,}\d|\b0\d{3}[\s\-]\d{3}[\s\-]\d{3,4}\b|\b07\d{8}\b)/g,
    filtru: (v) => { const n = cifre(v).length; return n >= 9 && n <= 15; } },
  { tip: "locatie", eticheta: "Coordonate GPS", severitate: "mare", masca: "[LOCAȚIE MASCATĂ]",
    regex: /-?\d{1,3}\.\d{4,}\s*,\s*-?\d{1,3}\.\d{4,}/g },
  { tip: "locatie", eticheta: "Locație/adresă etichetată", severitate: "mare", masca: "[LOCAȚIE MASCATĂ]",
    regex: /\b(locație|locatie|adresă|adresa|GPS)\s*:\s*([^\n]+)/gi, pastreazaEticheta: true },
  { tip: "locatie", eticheta: "Adresă stradală", severitate: "medie", masca: "[ADRESĂ MASCATĂ]",
    regex: /\b(?:Str\.|Strada|Bd\.|Bulevardul|Aleea|Calea)\s+[A-ZĂÂÎȘȚ][^,\n]{2,40}?(?:\s+nr\.?\s*\d+[A-Za-z]?)?(?=[,\n]|$)/g },
  { tip: "locatie", eticheta: "Cod poștal + localitate", severitate: "mica", masca: "[LOCAȚIE MASCATĂ]",
    regex: /\b\d{5}\s+[A-ZĂÂÎȘȚ][a-zăâîșț]{2,}\b/g },
  { tip: "notificare", eticheta: "Notificare (aplicație)", severitate: "medie", masca: "[NOTIFICARE MASCATĂ]",
    regex: /^[ \t]*\[(?:WhatsApp|Telegram|Instagram|Messenger|Signal|SMS|Gmail)\][^\n]*/gm },
  { tip: "notificare", eticheta: "Notificare etichetată", severitate: "medie", masca: "[NOTIFICARE MASCATĂ]",
    regex: /\b(notificare|notification)\s*:\s*([^\n]+)/gi, pastreazaEticheta: true },
  { tip: "nume", eticheta: "Nume cu titlu", severitate: "medie", masca: "[NUME MASCAT]",
    regex: /\b(?:domnul|doamna|dl\.|dna\.|Herr|Frau)\s+[A-ZĂÂÎȘȚ][a-zăâîșț]+(?:\s+[A-ZĂÂÎȘȚ][a-zăâîșț]+)?/g },
];

interface Brut { start: number; end: number; tipar: Tipar }

/** Forma normalizată (NFC, lowercase) + harta pozițiilor către textul original. */
interface Normalizat {
  text: string;
  /** Pentru fiecare unitate din textul normalizat: [start, end) în originalul NFC. */
  start: number[];
  end: number[];
}

// Normalizarea per segment: lungimea textului NFC poate diferi de original,
// deci păstrăm harta pozițiilor pentru a masca exact span-ul din textul primit.
function normalizeazaCuHarta(text: string): Normalizat {
  let nfc = text;
  try { nfc = text.normalize("NFC"); } catch { /* text deja valid */ }
  let normalizat = "";
  const start: number[] = [];
  const end: number[] = [];
  let i = 0;
  while (i < nfc.length) {
    // Grupăm litera de bază cu eventualele semne combinante care o urmează.
    let j = i + 1;
    while (j < nfc.length && /\p{M}/u.test(nfc[j])) j++;
    const bucata = nfc.slice(i, j);
    // Lowercase pe segment: unele litere își schimbă lungimea la micșorare.
    let jos = bucata.toLowerCase();
    if (jos.length === 0) jos = bucata;
    for (const ch of Array.from(jos)) {
      normalizat += ch;
      for (let k = 0; k < ch.length; k++) { start.push(i); end.push(j); }
    }
    i = j;
  }
  return { text: normalizat, start, end };
}

function scapaRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function rezultatBlocat(eticheta: string): RezultatScanare {
  return {
    blocat: true, eticheta, constatari: [], textMascat: null,
    previzualizare: { inainte: null, dupa: null },
    necesitaAprobareExacta: true, originalulPoatePleca: false,
  };
}

export function scaneazaText(text: unknown, optiuni: OptiuniScanare = {}): RezultatScanare {
  if (typeof text !== "string") return rezultatBlocat("Blocat: intrarea nu e text (fail-closed).");
  if (text.length > LIMITA_CARACTERE) {
    return rezultatBlocat("Blocat: text prea mare pentru scanare completă; nu pretindem că e curat.");
  }
  if (text.includes("\0")) return rezultatBlocat("Blocat: conținut binar detectat (fail-closed).");

  const brute: Brut[] = [];
  for (const tipar of TIPARE) {
    const re = new RegExp(tipar.regex.source, tipar.regex.flags);
    let m: RegExpExecArray | null = re.exec(text);
    while (m !== null) {
      let start = m.index;
      let valoare = m[0];
      if (tipar.pastreazaEticheta && m[2] !== undefined) {
        valoare = m[2];
        start = m.index + m[0].lastIndexOf(valoare);
      }
      if (valoare.length === 0) { re.lastIndex += 1; m = re.exec(text); continue; }
      if (tipar.filtru && !tipar.filtru(valoare)) { m = re.exec(text); continue; }
      brute.push({ start, end: start + valoare.length, tipar });
      m = re.exec(text);
    }
  }

  // Numele cunoscute: potrivire insensibilă la normalizarea Unicode (NFC/NFD).
  const nume = (optiuni.numeCunoscute ?? [])
    .filter((n): n is string => typeof n === "string" && n.trim().length >= 2)
    .map((n) => n.trim().normalize("NFC").toLowerCase());
  if (nume.length > 0) {
    const harta = normalizeazaCuHarta(text);
    const tiparNume: Tipar = {
      tip: "nume", eticheta: "Nume cunoscut", severitate: "medie", masca: "[NUME MASCAT]",
      regex: /$^/g,
    };
    const re = new RegExp(
      `(?<![\\p{L}\\p{N}_])(?:${nume.map(scapaRegex).join("|")})(?![\\p{L}\\p{N}_])`,
      "giu",
    );
    let m: RegExpExecArray | null = re.exec(harta.text);
    while (m !== null) {
      if (m[0].length === 0) { re.lastIndex += 1; m = re.exec(harta.text); continue; }
      const primul = m.index;
      const ultimul = m.index + m[0].length - 1;
      // Span-ul în original: de la începutul primei unități până la finalul ultimei.
      brute.push({ start: harta.start[primul], end: harta.end[ultimul], tipar: tiparNume });
      m = re.exec(harta.text);
    }
  }

  // Suprapuneri: câștigă startul mai devreme, apoi lungimea, apoi severitatea.
  brute.sort((a, b) =>
    a.start - b.start ||
    (b.end - b.start) - (a.end - a.start) ||
    RANG[b.tipar.severitate] - RANG[a.tipar.severitate]);
  const acceptate: Brut[] = [];
  let ocupatPanaLa = -1;
  for (const b of brute) {
    if (b.start < ocupatPanaLa) continue;
    acceptate.push(b);
    ocupatPanaLa = b.end;
  }

  let mascat = "";
  let inainte = "";
  let cursor = 0;
  for (const b of acceptate) {
    mascat += text.slice(cursor, b.start) + b.tipar.masca;
    inainte += text.slice(cursor, b.start)
      + `[${b.tipar.eticheta}: ascuns, ${b.end - b.start} caractere]`;
    cursor = b.end;
  }
  mascat += text.slice(cursor);
  inainte += text.slice(cursor);

  const constatari: Constatare[] = acceptate.map((b) => ({
    tip: b.tipar.tip, eticheta: b.tipar.eticheta, severitate: b.tipar.severitate,
    pozitieStart: b.start, lungime: b.end - b.start, masca: b.tipar.masca,
  }));

  return {
    blocat: false,
    eticheta: constatari.length === 0
      ? "Nimic sensibil găsit de tipare (nu e garanție)."
      : `${constatari.length} elemente sensibile găsite; originalul cere aprobare exactă.`,
    constatari,
    textMascat: mascat,
    previzualizare: { inainte, dupa: mascat },
    necesitaAprobareExacta: constatari.length > 0,
    originalulPoatePleca: false,
  };
}

const EXTENSII_SENSIBILE = [".env", ".pem", ".key", ".p12", ".pfx"];
const NUME_SENSIBILE = ["id_rsa", "id_ed25519", "credentials", ".netrc"];

export interface RezultatFisier extends RezultatScanare {
  numeFisierMascat: string | null;
}

export function scaneazaFisier(
  numeFisier: unknown,
  continut: unknown,
  optiuni: OptiuniScanare = {},
): RezultatFisier {
  if (typeof numeFisier !== "string" || numeFisier.trim() === "") {
    return { ...rezultatBlocat("Blocat: nume de fișier invalid (fail-closed)."), numeFisierMascat: null };
  }
  const numeScanat = scaneazaText(numeFisier, optiuni);
  const mic = numeFisier.toLowerCase();
  if (EXTENSII_SENSIBILE.some((e) => mic.endsWith(e)) || NUME_SENSIBILE.some((n) => mic.includes(n))) {
    return {
      ...rezultatBlocat("Blocat: fișier sensibil după nume/extensie; conținutul nu se scanează spre trimitere."),
      numeFisierMascat: numeScanat.textMascat,
    };
  }
  const rez = scaneazaText(continut, optiuni);
  return { ...rez, numeFisierMascat: numeScanat.textMascat };
}

export interface DecizieTrimitere {
  originalPermis: boolean;
  mascatPermis: boolean;
  eticheta: string;
}

/** Originalul pleacă doar fără constatări sau cu aprobare exactă explicită. */
export function decizieTrimitere(rezultat: RezultatScanare, aprobareExacta: boolean): DecizieTrimitere {
  if (rezultat.blocat) {
    return { originalPermis: false, mascatPermis: false, eticheta: "Blocat complet (fail-closed)." };
  }
  if (rezultat.constatari.length === 0) {
    return { originalPermis: true, mascatPermis: true, eticheta: "Nimic sensibil găsit; trimiterea e permisă." };
  }
  if (aprobareExacta === true) {
    return {
      originalPermis: true, mascatPermis: true,
      eticheta: "Aprobare exactă primită pentru original; varianta mascată rămâne recomandată.",
    };
  }
  return {
    originalPermis: false, mascatPermis: true,
    eticheta: "Originalul nu pleacă fără aprobare exactă; varianta mascată poate pleca.",
  };
}
