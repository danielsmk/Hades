// clipboard-bridge.ts — card clipboard cu expirare 60s și scan de secrete.
// Secretele sunt mascate și nu sunt afișate/stocate niciodată în clar.
// După expirare nimic nu rămâne stocat; expirarea emite o chitanță.

export const EXPIRARE_MS = 60_000;
export const MAX_CARACTERE = 100_000;
const MASCA = "•••mascat•••";

export interface CardClipboard {
  id: string;
  /** Previziune sigură de afișat: secretele sunt deja mascate. */
  previziune: string;
  contineSecrete: boolean;
  tipuriSecrete: string[];
  creatLa: number;
  expiraLa: number;
  eticheta: string;
}

export interface ChitantaExpirare {
  id: string;
  expiratLa: number | null; // null = șters cu timp invalid
  motiv: "expirare-60s" | "sters-manual";
  continutSters: true;
  eticheta: string;
}

function luhnValid(cifre: string): boolean {
  let suma = 0;
  let dubla = false;
  for (let i = cifre.length - 1; i >= 0; i--) {
    let d = cifre.charCodeAt(i) - 48;
    if (dubla) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    suma += d;
    dubla = !dubla;
  }
  return suma % 10 === 0;
}

const MODELE_SECRETE: {
  tip: string;
  regex: RegExp;
  pastreazaEticheta?: boolean;
  valideaza?: (potrivire: string) => boolean;
}[] = [
  { tip: "jwt", regex: /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g },
  { tip: "bearer", regex: /\bBearer\s+\S+/g },
  {
    tip: "parola-sau-token",
    regex: /\b(parola|password|passwd|pwd|token|api[_-]?key|secret|cheie)(\s*[:=]\s*)\S+/gi,
    pastreazaEticheta: true,
  },
  { tip: "token-prefixat", regex: /\b(?:ghp|gho|ghu|sk|AKIA)[-_A-Za-z0-9]{8,}\b/g },
  { tip: "hex-lung", regex: /\b[0-9a-fA-F]{32,}\b/g },
  {
    tip: "card-bancar",
    regex: /\b(?:\d[ -]?){13,19}\b/g,
    valideaza: (potrivire) => {
      const cifre = potrivire.replace(/[ -]/g, "");
      return /^\d{13,19}$/.test(cifre) && luhnValid(cifre);
    },
  },
];

export function scaneazaSecrete(text: string): { textMascat: string; tipuri: string[] } {
  let textMascat = text;
  const tipuri: string[] = [];
  for (const model of MODELE_SECRETE) {
    textMascat = textMascat.replace(model.regex, (...args: unknown[]) => {
      const potrivire = String(args[0]);
      if (model.valideaza && !model.valideaza(potrivire)) return potrivire;
      if (!tipuri.includes(model.tip)) tipuri.push(model.tip);
      if (model.pastreazaEticheta) return `${args[1]}${args[2]}${MASCA}`;
      return MASCA;
    });
  }
  return { textMascat, tipuri };
}

interface CardStocat {
  card: CardClipboard;
  /** Doar varianta mascată dacă există secrete; clarul nu se stochează. */
  continut: string;
}

export function creeazaPunteClipboard(opt: { genereazaId?: () => string } = {}) {
  const carduri = new Map<string, CardStocat>();
  let contor = 0;

  function creeazaCard(
    text: string,
    acum: number,
  ): { ok: boolean; motiv?: string; card?: CardClipboard } {
    if (typeof acum !== "number" || !Number.isFinite(acum) || acum < 0) {
      return { ok: false, motiv: "timp-invalid" };
    }
    if (typeof text !== "string" || !text.trim()) return { ok: false, motiv: "text-gol" };
    if (text.length > MAX_CARACTERE) return { ok: false, motiv: "text-prea-lung" };
    const { textMascat, tipuri } = scaneazaSecrete(text);
    const id = opt.genereazaId ? opt.genereazaId() : `card-${++contor}`;
    if (carduri.has(id)) return { ok: false, motiv: "id-duplicat" };
    const card: CardClipboard = {
      id,
      previziune: textMascat.slice(0, 200),
      contineSecrete: tipuri.length > 0,
      tipuriSecrete: tipuri,
      creatLa: acum,
      expiraLa: acum + EXPIRARE_MS,
      eticheta:
        tipuri.length > 0
          ? "Card clipboard — secrete mascate, expiră în 60s"
          : "Card clipboard — expiră în 60s",
    };
    carduri.set(id, { card, continut: textMascat });
    return { ok: true, card };
  }

  function expiraUnul(id: string, acum: number, motiv: ChitantaExpirare["motiv"]): ChitantaExpirare {
    carduri.delete(id);
    return {
      id,
      expiratLa: acum,
      motiv,
      continutSters: true,
      eticheta: "Chitanță: conținut clipboard șters, nimic stocat",
    };
  }

  function timpValid(acum: number): boolean {
    return typeof acum === "number" && Number.isFinite(acum) && acum >= 0;
  }

  function citeste(
    id: string,
    acum: number,
  ): { ok: boolean; motiv?: string; continut?: string; chitanta?: ChitantaExpirare } {
    // Timp invalid: refuz fără conținut, cardul rămâne.
    if (!timpValid(acum)) return { ok: false, motiv: "timp-invalid" };
    const stocat = carduri.get(id);
    if (!stocat) return { ok: false, motiv: "card-inexistent-sau-expirat" };
    if (acum >= stocat.card.expiraLa) {
      return { ok: false, motiv: "expirat", chitanta: expiraUnul(id, acum, "expirare-60s") };
    }
    return { ok: true, continut: stocat.continut };
  }

  /** Mătură cardurile expirate; întoarce chitanțele. */
  function expira(acum: number): ChitantaExpirare[] {
    const chitante: ChitantaExpirare[] = [];
    // Timp invalid: fără maturare, fără ștergere.
    if (!timpValid(acum)) return chitante;
    for (const [id, stocat] of [...carduri]) {
      if (acum >= stocat.card.expiraLa) chitante.push(expiraUnul(id, acum, "expirare-60s"));
    }
    return chitante;
  }

  function sterge(id: string, acum: number): ChitantaExpirare | null {
    if (!carduri.has(id)) return null;
    // Privacy: ștergerea are loc oricum; timpul invalid devine expiratLa null.
    if (!timpValid(acum)) {
      carduri.delete(id);
      return {
        id,
        expiratLa: null,
        motiv: "sters-manual",
        continutSters: true,
        eticheta: "Chitanță: conținut clipboard șters, nimic stocat",
      };
    }
    return expiraUnul(id, acum, "sters-manual");
  }

  function numarCarduriActive(acum: number): number {
    // Timp invalid: număr curent, fără maturare.
    if (timpValid(acum)) expira(acum);
    return carduri.size;
  }

  return { creeazaCard, citeste, expira, sterge, numarCarduriActive };
}
