// Arbitru VRAM: estimează model + context (KV cache) față de buget.
// Date necunoscute = „riscant", niciodată „sigur". Estimările sunt
// aproximări în GB zecimali; verdictul sigur cere toate datele cunoscute
// și marjă față de buget.

export type Cuantizare = "fp16" | "q8" | "q5" | "q4" | "q3" | "q2";
export type VerdictVram = "sigur" | "riscant" | "nu-incapa";

export interface IntrareVram {
  /** Miliarde de parametri, ex. 9 pentru un model de 9B. */
  parametriMiliarde?: number;
  cuantizare?: Cuantizare;
  /** Alternativă directă: dimensiunea greutăților, dacă e cunoscută. */
  dimensiuneModelGB?: number;
  contextTokeni?: number;
  /** Octeți KV per token, dacă sunt cunoscuți. */
  kvBytesPerToken?: number;
  /** Sau din arhitectură: KV ≈ 2 (K+V) × straturi × dimensiune ascunsă × 2 octeți. */
  straturi?: number;
  dimensiuneAscunsa?: number;
  /** Overhead runtime (buffere, activări); implicit 0,5 GB. */
  overheadGB?: number;
  /** Buget VRAM; implicit 8 GB. */
  bugetGB?: number;
  /** Rezervă păstrată liberă pentru verdictul „sigur"; implicit 0,5 GB. */
  rezervaGB?: number;
}

export interface RezultatVram {
  verdict: VerdictVram;
  eticheta: string;
  bugetGB: number;
  /** Estimarea totală, sau undefined dacă nu poate fi calculată. */
  estimareGB?: number;
  detalii: { greutatiGB?: number; kvGB?: number; overheadGB: number };
  necunoscute: string[];
  alternative: string[];
  motiv: string;
}

// Octeți per parametru, aproximări uzuale (inclusiv overhead de cuantizare).
const BYTES_PER_PARAMETRU: Record<Cuantizare, number> = {
  fp16: 2, q8: 1.06, q5: 0.69, q4: 0.56, q3: 0.43, q2: 0.31,
};

function pozitiv(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v > 0;
}

// Valoare explicită finită >= 0 (inclusiv 0) este onorată; altfel default.
function nenegativ(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

function rotunjeste(v: number): number {
  return Math.round(v * 100) / 100;
}

export function arbitreazaVram(intrare: IntrareVram): RezultatVram {
  const bugetGB = nenegativ(intrare.bugetGB) ? intrare.bugetGB : 8;
  const rezervaGB = nenegativ(intrare.rezervaGB) ? intrare.rezervaGB : 0.5;
  const overheadGB = nenegativ(intrare.overheadGB) ? intrare.overheadGB : 0.5;
  const necunoscute: string[] = [];

  let greutatiGB: number | undefined;
  if (pozitiv(intrare.dimensiuneModelGB)) {
    greutatiGB = intrare.dimensiuneModelGB;
  } else if (pozitiv(intrare.parametriMiliarde) &&
             typeof intrare.cuantizare === "string" &&
             Object.prototype.hasOwnProperty.call(BYTES_PER_PARAMETRU, intrare.cuantizare)) {
    greutatiGB = intrare.parametriMiliarde *
      BYTES_PER_PARAMETRU[intrare.cuantizare];
  } else {
    necunoscute.push("dimensiunea greutăților modelului");
  }

  let kvGB: number | undefined;
  if (!pozitiv(intrare.contextTokeni)) {
    necunoscute.push("lungimea contextului");
  } else if (pozitiv(intrare.kvBytesPerToken)) {
    kvGB = (intrare.contextTokeni * intrare.kvBytesPerToken) / 1e9;
  } else if (pozitiv(intrare.straturi) && pozitiv(intrare.dimensiuneAscunsa)) {
    kvGB = (intrare.contextTokeni * 2 * intrare.straturi *
      intrare.dimensiuneAscunsa * 2) / 1e9;
  } else {
    necunoscute.push("dimensiunea KV cache-ului per token");
  }

  const alternative: string[] = [];
  const propuneAlternative = (): void => {
    if (pozitiv(intrare.parametriMiliarde) && intrare.cuantizare !== "q4" &&
        intrare.cuantizare !== "q3" && intrare.cuantizare !== "q2")
      alternative.push(
        `Cuantizare q4: greutățile ar scădea la ~${rotunjeste(
          intrare.parametriMiliarde * BYTES_PER_PARAMETRU.q4)} GB`);
    alternative.push("Offload parțial pe CPU/RAM (straturi în afara VRAM-ului)");
    alternative.push("Context mai scurt, pentru un KV cache mai mic");
    alternative.push("Amânare până se eliberează VRAM (închide alte procese GPU)");
  };

  const detalii: { greutatiGB?: number; kvGB?: number; overheadGB: number } = { overheadGB };
  if (greutatiGB !== undefined) detalii.greutatiGB = rotunjeste(greutatiGB);
  if (kvGB !== undefined) detalii.kvGB = rotunjeste(kvGB);
  const baza = { bugetGB, necunoscute, alternative, detalii };

  // Limita inferioară cunoscută depășește deja bugetul: nu încape, sigur.
  const limitaInferioara = (greutatiGB ?? 0) + (kvGB ?? 0) + overheadGB;
  if ((greutatiGB !== undefined || kvGB !== undefined) && limitaInferioara > bugetGB) {
    propuneAlternative();
    return { ...baza, verdict: "nu-incapa", eticheta: "Nu încape în VRAM",
      estimareGB: rotunjeste(limitaInferioara),
      motiv: `Chiar limita inferioară cunoscută (${rotunjeste(limitaInferioara)} GB) ` +
        `depășește bugetul de ${bugetGB} GB` };
  }

  if (greutatiGB === undefined || kvGB === undefined) {
    propuneAlternative();
    return { ...baza, verdict: "riscant", eticheta: "Riscant — date incomplete",
      motiv: `Necunoscute: ${necunoscute.join(", ")}; fără ele nu se poate ` +
        `declara „sigur"` };
  }

  const total = greutatiGB + kvGB + overheadGB;
  if (total + rezervaGB <= bugetGB) {
    return { ...baza, verdict: "sigur", eticheta: "Sigur în VRAM",
      estimareGB: rotunjeste(total),
      motiv: `Estimare ${rotunjeste(total)} GB + rezervă ${rezervaGB} GB ` +
        `în bugetul de ${bugetGB} GB` };
  }
  propuneAlternative();
  return { ...baza, verdict: "riscant", eticheta: "Riscant — aproape de limită",
    estimareGB: rotunjeste(total),
    motiv: `Estimarea ${rotunjeste(total)} GB lasă mai puțin de ${rezervaGB} GB ` +
      `rezervă în bugetul de ${bugetGB} GB` };
}
