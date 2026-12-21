// agent-trust.ts — ledger de încredere per agent, din rezultate reale.
// Pur, fără dependențe, timp injectat în evenimente. Nicio delegare automată:
// modulul doar sugerează, cu numere; decizia rămâne la om.

export type RezultatEveniment =
  | "patch-trimis"
  | "gate-trecut"
  | "gate-picat"
  | "teste-trecute"
  | "teste-picate"
  | "aprobat"
  | "respins"
  | "regresie";

const REZULTATE: readonly RezultatEveniment[] = [
  "patch-trimis",
  "gate-trecut",
  "gate-picat",
  "teste-trecute",
  "teste-picate",
  "aprobat",
  "respins",
  "regresie",
];

export interface EvenimentAgent {
  agent: string;
  tipSarcina: string;
  rezultat: RezultatEveniment;
  /** Timp injectat (ms epoch), furnizat de apelant. */
  la: number;
}

export interface LedgerAgenti {
  evenimente: readonly EvenimentAgent[];
}

export interface SumarAgent {
  agent: string;
  tipSarcina: string | null;
  patchuri: number;
  gateTrecut: number;
  gatePicat: number;
  testeTrecute: number;
  testePicate: number;
  aprobate: number;
  respinse: number;
  regresii: number;
  /** aprobate / (aprobate + respinse); null dacă nu există decizii. */
  rataAprobare: number | null;
  /** Decizii (aprobate+respinse) — baza eșantionului. */
  esantion: number;
  esantionMic: boolean;
  /** Scor transparent: aprobat +2, gate/teste trecute +1, respins/gate/teste picate −1, regresie −3. */
  scor: number;
}

export interface SugestieAgent {
  sugestie: string | null;
  delegareAutomata: false;
  incredere: "suficientă" | "scăzută (eșantion mic)" | "niciuna";
  motiv: string;
  clasament: SumarAgent[];
}

export const ESANTION_MINIM_IMPLICIT = 5;

// Eșantion nefinit sau <1 → minimul implicit (fail-closed).
function esantionValid(sauImplicit: number): number {
  return Number.isFinite(sauImplicit) && sauImplicit >= 1
    ? sauImplicit
    : ESANTION_MINIM_IMPLICIT;
}

export function creeazaLedger(): LedgerAgenti {
  return Object.freeze({ evenimente: Object.freeze([]) });
}

/** Adaugă un eveniment, întorcând un ledger nou (cel vechi rămâne neatins). */
export function inregistreaza(ledger: LedgerAgenti, eveniment: EvenimentAgent): LedgerAgenti {
  if (!ledger || !Array.isArray(ledger.evenimente))
    throw new Error("Ledger invalid.");
  if (!eveniment?.agent?.trim()) throw new Error("Eveniment fără agent.");
  if (!eveniment.tipSarcina?.trim()) throw new Error("Eveniment fără tip de sarcină.");
  if (!REZULTATE.includes(eveniment.rezultat))
    throw new Error(`Rezultat necunoscut: „${String(eveniment.rezultat)}”.`);
  if (!Number.isFinite(eveniment.la)) throw new Error("Eveniment fără timp injectat valid.");
  const copie = Object.freeze({ ...eveniment });
  return Object.freeze({ evenimente: Object.freeze([...ledger.evenimente, copie]) });
}

export function sumarAgent(
  ledger: LedgerAgenti,
  agent: string,
  tipSarcina?: string,
  esantionMinim: number = ESANTION_MINIM_IMPLICIT,
): SumarAgent {
  esantionMinim = esantionValid(esantionMinim);
  const s: SumarAgent = {
    agent,
    tipSarcina: tipSarcina ?? null,
    patchuri: 0,
    gateTrecut: 0,
    gatePicat: 0,
    testeTrecute: 0,
    testePicate: 0,
    aprobate: 0,
    respinse: 0,
    regresii: 0,
    rataAprobare: null,
    esantion: 0,
    esantionMic: true,
    scor: 0,
  };
  const evenimente = Array.isArray(ledger?.evenimente) ? ledger.evenimente : [];
  for (const e of evenimente) {
    if (!e || typeof e !== "object" || Array.isArray(e)) continue;
    if (e.agent !== agent) continue;
    if (tipSarcina !== undefined && e.tipSarcina !== tipSarcina) continue;
    switch (e.rezultat) {
      case "patch-trimis": s.patchuri++; break;
      case "gate-trecut": s.gateTrecut++; s.scor += 1; break;
      case "gate-picat": s.gatePicat++; s.scor -= 1; break;
      case "teste-trecute": s.testeTrecute++; s.scor += 1; break;
      case "teste-picate": s.testePicate++; s.scor -= 1; break;
      case "aprobat": s.aprobate++; s.scor += 2; break;
      case "respins": s.respinse++; s.scor -= 1; break;
      case "regresie": s.regresii++; s.scor -= 3; break;
    }
  }
  s.esantion = s.aprobate + s.respinse;
  s.rataAprobare = s.esantion ? Math.round((s.aprobate / s.esantion) * 10000) / 10000 : null;
  s.esantionMic = s.esantion < esantionMinim;
  return s;
}

/**
 * Sugerează un agent pentru un tip de sarcină, doar din numere.
 * Fail-closed: fără date, cu eșantion mic la toți sau la egalitate exactă
 * în frunte → sugestie null (clasamentul tot se arată, marcat).
 */
export function sugereazaAgent(
  ledger: LedgerAgenti,
  tipSarcina: string,
  optiuni: { esantionMinim?: number } = {},
): SugestieAgent {
  const esantionMinim = esantionValid(optiuni.esantionMinim ?? ESANTION_MINIM_IMPLICIT);
  const evenimente = Array.isArray(ledger?.evenimente) ? ledger.evenimente : [];
  const agenti = [
    ...new Set(
      evenimente
        .filter((e) => e && typeof e === "object" && !Array.isArray(e))
        .filter((e) => e.tipSarcina === tipSarcina)
        .map((e) => e.agent),
    ),
  ];
  const clasament = agenti
    .map((a) => sumarAgent(ledger, a, tipSarcina, esantionMinim))
    .sort((x, y) => y.scor - x.scor || x.agent.localeCompare(y.agent));

  const baza = { delegareAutomata: false as const, clasament };
  if (clasament.length === 0)
    return {
      ...baza,
      sugestie: null,
      incredere: "niciuna",
      motiv: `Niciun istoric pentru „${tipSarcina}” — nu sugerez pe ghicite.`,
    };
  const [primul, alDoilea] = clasament;
  if (primul.esantionMic)
    return {
      ...baza,
      sugestie: null,
      incredere: "scăzută (eșantion mic)",
      motiv: `Cel mai bun istoric (${primul.agent}) are doar ${primul.esantion} decizii, sub minimul de ${esantionMinim} — eșantion mic, fără sugestie fermă.`,
    };
  if (alDoilea && alDoilea.scor === primul.scor)
    return {
      ...baza,
      sugestie: null,
      incredere: "niciuna",
      motiv: `Egalitate în frunte (${primul.agent} și ${alDoilea.agent}, scor ${primul.scor}) — alege omul.`,
    };
  return {
    ...baza,
    sugestie: primul.agent,
    incredere: "suficientă",
    motiv: `${primul.agent}: scor ${primul.scor}, ${primul.aprobate} aprobate / ${primul.respinse} respinse, ${primul.regresii} regresii pe „${tipSarcina}”. Sugestie, nu delegare automată.`,
  };
}
