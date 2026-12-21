// number-grounding.ts — leagă cifrele din text de surse furnizate.
// Ce nu se găsește în surse = „neverificat”. Nu se inventează surse.

export type FelSursă = "unealtă" | "fișier" | "memorie" | "calcul";

export interface Sursă {
  id: string;
  fel: FelSursă;
  etichetă: string;            // ex. „ieșire bun test”, „MEMORY.md”
  text?: string;               // cifrele se extrag din text
  valori?: number[];           // sau valori explicite (ex. rezultat de calcul)
}

export interface CifrăLegată {
  brut: string;                // cum apare în text, ex. „1.234,56 MB”
  valoare: number;
  unitate: string | null;
  poziție: number;             // index în text
  verificat: boolean;
  surse: string[];             // id-uri de surse furnizate care conțin valoarea
  etichetă: string;            // „verificat (fișier: …)” / „neverificat”
}

export interface RezultatLegare {
  cifre: CifrăLegată[];
  total: number;
  verificate: number;
  neverificate: number;
  etichetă: string;
}

const UNITĂȚI = [
  "ms", "s", "min", "h", "zile", "zi", "bytes", "byte", "KB", "MB", "GB", "TB",
  "%", "€", "$", "lei", "RON", "EUR", "USD", "tokens", "tokeni", "linii", "fișiere",
  "teste", "apeluri", "ori", "x", "°C", "km", "m", "cm", "mm", "kg", "g",
];
// Număr RO/EN: 1.234,56 | 1,5 | 1.5 | 1234 | -3,2 ; unitate opțională lipită sau cu spațiu.
const TIPAR = new RegExp(
  String.raw`-?\d{1,3}(?:\.\d{3})+(?:,\d+)?|-?\d+(?:[.,]\d+)?`,
  "g",
);

export function parseazăNumăr(brut: string): number {
  const s = brut.trim();
  if (/^-?\d{1,3}(\.\d{3})+(,\d+)?$/.test(s))        // 1.234,56 / 1.234
    return Number(s.replace(/\./g, "").replace(",", "."));
  return Number(s.replace(",", "."));                  // 1,5 / 1.5 / 42
}

interface CifrăBrută { brut: string; valoare: number; unitate: string | null; poziție: number }

export function extrageCifre(text: string): CifrăBrută[] {
  const rezultat: CifrăBrută[] = [];
  for (const m of text.matchAll(TIPAR)) {
    const poziție = m.index ?? 0;
    // Nu prinde cifre lipite de litere înainte (ex. v0, sha256, id-uri) — nu-s mărimi.
    const înainte = poziție > 0 ? text[poziție - 1] : "";
    const lipitDeCifră = m[0].startsWith("-") && /\d/.test(înainte);
    if (/[\p{L}\d_]/u.test(înainte) && !lipitDeCifră) continue;
    // Minusul e semn doar la început sau după separator; după cifră/„)”/literă
    // nu e semn (ex. „2-3” -> [2, 3], nu [2, -3]): scoatem doar minusul.
    const brutNumăr = (m[0].startsWith("-") && poziție > 0 && /[\p{L}\d_)]/u.test(înainte))
      ? m[0].slice(1) : m[0];
    // Unitate imediat după număr (cu cel mult un spațiu), din lista cunoscută.
    const rest = text.slice(poziție + m[0].length);
    const potrivireUnitate = rest.match(/^ ?([^\s,;:)\]]+)/);
    let unitate: string | null = null;
    let brut = brutNumăr;
    if (potrivireUnitate && UNITĂȚI.includes(potrivireUnitate[1])) {
      unitate = potrivireUnitate[1];
      brut = brutNumăr + rest.slice(0, potrivireUnitate[0].length);
    } else if (rest.startsWith("%")) {
      unitate = "%"; brut = brutNumăr + "%";
    }
    rezultat.push({ brut, valoare: parseazăNumăr(brutNumăr), unitate, poziție });
  }
  return rezultat;
}

export function leagăCifre(text: string, surse: Sursă[]): RezultatLegare {
  if (typeof text !== "string") throw new Error("Text lipsă: refuz.");
  if (!Array.isArray(surse)) throw new Error("Surse lipsă: refuz (nu inventez surse).");
  const iduri = new Set<string>();
  // Index valoare -> surse; unitatea din sursă se păstrează pentru compatibilitate.
  const index: { valoare: number; unitate: string | null; sursă: Sursă }[] = [];
  for (const s of surse) {
    if (!s.id?.trim() || iduri.has(s.id)) throw new Error(`Sursă cu id lipsă/duplicat: ${String(s.id)}`);
    iduri.add(s.id);
    if (!["unealtă", "fișier", "memorie", "calcul"].includes(s.fel))
      throw new Error(`Fel de sursă necunoscut la ${s.id}: ${String(s.fel)}`);
    if (s.text === undefined && s.valori === undefined)
      throw new Error(`Sursa ${s.id} n-are nici text, nici valori: refuz.`);
    if (s.text) for (const c of extrageCifre(s.text)) index.push({ valoare: c.valoare, unitate: c.unitate, sursă: s });
    for (const v of s.valori ?? []) {
      if (!Number.isFinite(v)) throw new Error(`Valoare ne-finită în sursa ${s.id}.`);
      index.push({ valoare: v, unitate: null, sursă: s });
    }
  }

  const cifre: CifrăLegată[] = extrageCifre(text).map((c) => {
    const potriviri = index.filter((e) =>
      Math.abs(e.valoare - c.valoare) < 1e-9 &&
      // Nepotrivire doar când ambele au unitate și diferă (250 GB ≠ 250 ms);
      // o valoare fără unitate în sursă tot leagă cifra (833 din „833 pass”).
      (c.unitate === null || e.unitate === null || e.unitate === c.unitate));
    const surseId = [...new Set(potriviri.map((p) => p.sursă.id))];
    const prima = potriviri[0]?.sursă;
    return {
      brut: c.brut, valoare: c.valoare, unitate: c.unitate, poziție: c.poziție,
      verificat: surseId.length > 0,
      surse: surseId,
      etichetă: prima ? `verificat (${prima.fel}: ${prima.etichetă})` : "neverificat",
    };
  });

  const verificate = cifre.filter((c) => c.verificat).length;
  return {
    cifre, total: cifre.length, verificate, neverificate: cifre.length - verificate,
    etichetă: cifre.length === 0 ? "nicio cifră în text"
      : `${verificate}/${cifre.length} cifre verificate, ${cifre.length - verificate} neverificate`,
  };
}
