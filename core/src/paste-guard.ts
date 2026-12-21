// Gardă la lipire: scanează textul lipit pentru secrete (tipare + entropie
// simplă), maschează și oferă doar: trimite mascat / formular securizat /
// anulează. Secretul nu intră niciodată în output. Fără dependențe.
// Limite declarate: entropia e euristică — token-uri scurte sau cuvinte-parolă
// obișnuite pot scăpa; pragurile sunt alese să nu blocheze text normal.

export type TipSecret =
  | "cheie-privata" | "cheie-api" | "token" | "parola" | "iban" | "card" | "entropie-mare";

export interface ConstatareLipire {
  tip: TipSecret;
  eticheta: string;
  lungime: number;
  masca: string;
  // Niciodată valoarea.
}

export type OptiuneLipire = "trimite-mascat" | "formular-securizat" | "anuleaza" | "trimite-original";

export interface RezultatGarda {
  blocat: boolean;
  sigur: boolean;
  eticheta: string;
  constatari: ConstatareLipire[];
  textMascat: string | null;
  optiuni: OptiuneLipire[];
}

const LIMITA_CARACTERE = 100_000;

export function entropieShannon(s: string): number {
  if (s.length === 0) return 0;
  const frecvente = new Map<string, number>();
  for (const c of s) frecvente.set(c, (frecvente.get(c) ?? 0) + 1);
  let h = 0;
  for (const n of frecvente.values()) {
    const p = n / s.length;
    h -= p * Math.log2(p);
  }
  return h;
}

function claseCaractere(s: string): number {
  let n = 0;
  if (/[a-z]/.test(s)) n += 1;
  if (/[A-Z]/.test(s)) n += 1;
  if (/\d/.test(s)) n += 1;
  if (/[^A-Za-z0-9]/.test(s)) n += 1;
  return n;
}

function luhnValid(s: string): boolean {
  const d = s.replace(/\D/g, "");
  if (d.length < 13 || d.length > 19) return false;
  let suma = 0;
  for (let i = 0; i < d.length; i++) {
    let n = Number(d[d.length - 1 - i]);
    if (i % 2 === 1) { n *= 2; if (n > 9) n -= 9; }
    suma += n;
  }
  return suma % 10 === 0;
}

interface Tipar {
  tip: TipSecret;
  eticheta: string;
  masca: string;
  regex: RegExp;
  pastreazaEticheta?: boolean;
  filtru?: (v: string) => boolean;
}

const TIPARE: Tipar[] = [
  { tip: "cheie-privata", eticheta: "Cheie privată", masca: "[CHEIE PRIVATĂ MASCATĂ]",
    regex: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g },
  { tip: "token", eticheta: "Token Bearer", masca: "[TOKEN MASCAT]",
    regex: /\bBearer\s+[A-Za-z0-9._\-]{8,}/g },
  { tip: "cheie-api", eticheta: "Cheie API", masca: "[CHEIE API MASCATĂ]",
    regex: /\b(?:sk-[A-Za-z0-9_\-]{16,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|AKIA[0-9A-Z]{16}|xox[baprs]-[A-Za-z0-9\-]{10,}|AIza[A-Za-z0-9_\-]{20,})\b/g },
  { tip: "token", eticheta: "Token JWT", masca: "[TOKEN MASCAT]",
    regex: /\beyJ[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\.[A-Za-z0-9_\-]+\b/g },
  { tip: "parola", eticheta: "Parolă/secret atribuit", masca: "[SECRET MASCAT]",
    regex: /\b(parola|parolă|password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*(\S+)/gi, pastreazaEticheta: true },
  { tip: "iban", eticheta: "IBAN", masca: "[IBAN MASCAT]",
    regex: /\b[A-Z]{2}\d{2}(?:\s?[A-Z0-9]{4}){3,7}(?:\s?[A-Z0-9]{1,3})?\b/g,
    filtru: (v) => { const c = v.replace(/\s/g, ""); return c.length >= 15 && c.length <= 34; } },
  { tip: "card", eticheta: "Număr de card", masca: "[CARD MASCAT]",
    regex: /\b(?:\d[ -]?){12,18}\d\b/g, filtru: luhnValid },
];

interface Brut { start: number; end: number; tip: TipSecret; eticheta: string; masca: string }

function rezultatBlocat(eticheta: string): RezultatGarda {
  return { blocat: true, sigur: false, eticheta, constatari: [], textMascat: null, optiuni: ["anuleaza"] };
}

export function scaneazaLipire(text: unknown): RezultatGarda {
  if (typeof text !== "string" || text.length === 0) {
    return rezultatBlocat("Blocat: nimic de scanat sau intrare invalidă (fail-closed).");
  }
  if (text.length > LIMITA_CARACTERE) {
    return rezultatBlocat("Blocat: text lipit prea mare pentru scanare completă.");
  }
  if (text.includes("\0")) return rezultatBlocat("Blocat: conținut binar în textul lipit.");

  const brute: Brut[] = [];
  for (const tipar of TIPARE) {
    const re = new RegExp(tipar.regex.source, tipar.regex.flags);
    let m: RegExpExecArray | null;
    while ((m = re.exec(text)) !== null) {
      let start = m.index;
      let valoare = m[0];
      if (tipar.pastreazaEticheta && m[2] !== undefined) {
        valoare = m[2];
        start = m.index + m[0].lastIndexOf(valoare);
      }
      if (valoare.length === 0) { re.lastIndex += 1; continue; }
      if (tipar.filtru && !tipar.filtru(valoare)) continue;
      brute.push({ start, end: start + valoare.length, tip: tipar.tip, eticheta: tipar.eticheta, masca: tipar.masca });
    }
  }

  // Entropie simplă: token-uri lungi, mixte, greu de ghicit.
  const reToken = /[A-Za-z0-9+/=_\-]{24,}/g;
  let t: RegExpExecArray | null;
  while ((t = reToken.exec(text)) !== null) {
    const valoare = t[0];
    if (/^[a-z]+$/.test(valoare)) continue; // cuvânt lung obișnuit
    if (/^[0-9a-f]+$/i.test(valoare) && entropieShannon(valoare) <= 4.0) continue; // hash hex plauzibil
    if (claseCaractere(valoare) >= 3 && entropieShannon(valoare) > 4.2) {
      brute.push({
        start: t.index, end: t.index + valoare.length,
        tip: "entropie-mare", eticheta: "Șir cu entropie mare (posibil secret)", masca: "[SECRET MASCAT]",
      });
    }
  }

  brute.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
  // Intervalele suprapuse se unesc: masca acoperă uniunea, coada nu rămâne în clar.
  const acceptate: Brut[] = [];
  for (const b of brute) {
    const ultim = acceptate[acceptate.length - 1];
    if (ultim !== undefined && b.start < ultim.end) {
      if (b.end > ultim.end) ultim.end = b.end;
      continue;
    }
    acceptate.push({ ...b });
  }

  let mascat = "";
  let cursor = 0;
  for (const b of acceptate) {
    mascat += text.slice(cursor, b.start) + b.masca;
    cursor = b.end;
  }
  mascat += text.slice(cursor);

  const constatari: ConstatareLipire[] = acceptate.map((b) => ({
    tip: b.tip, eticheta: b.eticheta, lungime: b.end - b.start, masca: b.masca,
  }));

  if (constatari.length === 0) {
    return {
      blocat: false, sigur: true,
      eticheta: "Niciun secret găsit în textul lipit (tipare + entropie).",
      constatari, textMascat: text, optiuni: ["trimite-original", "anuleaza"],
    };
  }
  return {
    blocat: false, sigur: false,
    eticheta: `${constatari.length} posibile secrete în textul lipit. Alege: trimite mascat, formular securizat sau anulează.`,
    constatari, textMascat: mascat,
    optiuni: ["trimite-mascat", "formular-securizat", "anuleaza"],
  };
}

export interface DecizieLipire {
  permis: boolean;
  actiune: OptiuneLipire | "respins";
  textDeTrimis: string | null; // doar mascat sau original curat; niciodată secretul
  eticheta: string;
}

export function alegeOptiune(rezultat: RezultatGarda, optiune: OptiuneLipire): DecizieLipire {
  if (rezultat.blocat) {
    return { permis: false, actiune: "respins", textDeTrimis: null, eticheta: "Blocat complet (fail-closed)." };
  }
  if (!rezultat.optiuni.includes(optiune)) {
    return {
      permis: false, actiune: "respins", textDeTrimis: null,
      eticheta: "Refuzat: opțiunea nu e permisă pentru acest text (originalul cu secrete nu pleacă).",
    };
  }
  switch (optiune) {
    case "trimite-mascat":
      return { permis: true, actiune: optiune, textDeTrimis: rezultat.textMascat, eticheta: "Se trimite varianta mascată." };
    case "trimite-original":
      return { permis: true, actiune: optiune, textDeTrimis: rezultat.textMascat, eticheta: "Text curat; se trimite ca atare." };
    case "formular-securizat":
      return {
        permis: true, actiune: optiune, textDeTrimis: null,
        eticheta: "Secretul se introduce în formularul securizat, nu în chat.",
      };
    case "anuleaza":
      return { permis: true, actiune: optiune, textDeTrimis: null, eticheta: "Anulat; nimic nu se trimite." };
    default:
      return {
        permis: false, actiune: "respins", textDeTrimis: null,
        eticheta: "Refuzat: opțiune necunoscută (fail-closed).",
      };
  }
}
