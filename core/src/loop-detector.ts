// loop-detector.ts — îngheață la a 3-a repetare a aceleiași semnături fără progres.
import { createHash } from "node:crypto";

export interface Eveniment {
  unealtă: string;
  argumente?: unknown;
  eroare?: string;
  fișier?: string;
  /** true = s-a făcut progres real; resetează contorul buclei. */
  progres?: boolean;
}

export interface StareBuclă {
  înghețat: boolean;
  semnătură: string | null;
  repetări: number;
  prag: number;
  etichetă: string;
  raport: RaportBuclă | null;
}

export interface RaportBuclă {
  semnătură: string;
  unealtă: string;
  eroare: string | null;
  fișier: string | null;
  repetări: number;
  primaLa: string;
  ultimaLa: string;
  sugestie: string;
}

export interface DetectorBuclă {
  observă(ev: Eveniment): StareBuclă;
  marcheazăProgres(): StareBuclă;
  stare(): StareBuclă;
}

/**
 * Serializare stabilă: cheile sortate, ca ordinea din obiect să nu schimbe hash-ul.
 * Ciclurile pe ramura curentă devin „[circular]" (un DAG cu obiecte repetate
 * dar fără ciclu NU e marcat fals circular). BigInt devine „[bigint:<valoare>]".
 */
function stabil(v: unknown, stivă: Set<object> = new Set()): string {
  if (typeof v === "bigint") return `[bigint:${v.toString()}]`;
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "undefined";
  if (stivă.has(v)) return "[circular]";
  stivă.add(v);
  try {
    if (Array.isArray(v)) return `[${v.map((x) => stabil(x, stivă)).join(",")}]`;
    const chei = Object.keys(v as Record<string, unknown>).sort();
    return `{${chei.map((k) => `${JSON.stringify(k)}:${stabil((v as Record<string, unknown>)[k], stivă)}`).join(",")}}`;
  } finally {
    stivă.delete(v);
  }
}

export function semnăturăEveniment(ev: Eveniment): string {
  const material = [ev.unealtă, stabil(ev.argumente ?? null), ev.eroare ?? "", ev.fișier ?? ""].join("\n");
  return createHash("sha256").update(material).digest("hex").slice(0, 16);
}

export function creeazăDetectorBuclă(opțiuni: {
  acum?: () => number;
  prag?: number;               // repetări până la îngheț (implicit 3)
} = {}): DetectorBuclă {
  const acum = opțiuni.acum ?? (() => Date.now());
  const prag = opțiuni.prag ?? 3;
  if (!Number.isInteger(prag) || prag < 2) throw new Error("Prag invalid: minim 2 repetări.");

  let semnăturăCurentă: string | null = null;
  let repetări = 0;
  let înghețat = false;
  let ultimul: Eveniment | null = null;
  let primaLa = 0, ultimaLa = 0;

  function stare(): StareBuclă {
    const raport: RaportBuclă | null = semnăturăCurentă && repetări > 0 ? {
      semnătură: semnăturăCurentă,
      unealtă: ultimul?.unealtă ?? "",
      eroare: ultimul?.eroare ?? null,
      fișier: ultimul?.fișier ?? null,
      repetări,
      primaLa: new Date(primaLa).toISOString(),
      ultimaLa: new Date(ultimaLa).toISOString(),
      sugestie: înghețat
        ? "Oprește-te: aceeași acțiune a eșuat la fel de 3 ori. Schimbă abordarea sau cere ajutor."
        : "Nicio buclă confirmată încă.",
    } : null;
    return {
      înghețat, semnătură: semnăturăCurentă, repetări, prag,
      etichetă: înghețat
        ? `înghețat: buclă detectată (${repetări} repetări fără progres)`
        : repetări > 0 ? `atenție: ${repetări}/${prag} repetări fără progres` : "fără buclă",
      raport,
    };
  }

  function reset() {
    semnăturăCurentă = null; repetări = 0; înghețat = false; ultimul = null;
  }

  return {
    observă(ev) {
      if (!ev.unealtă?.trim()) throw new Error("Eveniment fără unealtă: refuz (fail-closed).");
      if (ev.progres) { reset(); return stare(); }
      if (înghețat) return stare(); // rămâne înghețat până la progres explicit
      const sem = semnăturăEveniment(ev);
      const t = acum();
      if (typeof t !== "number" || !Number.isFinite(t)) {
        throw new Error("Ceas invalid: timpul furnizat nu este finit (NaN/Infinity).");
      }
      if (sem === semnăturăCurentă) {
        repetări++;
      } else {
        // Semnătură nouă = alt drum; contorul pornește de la 1 pentru ea.
        semnăturăCurentă = sem; repetări = 1; primaLa = t;
      }
      ultimul = { ...ev };
      ultimaLa = t;
      if (repetări >= prag) înghețat = true;
      return stare();
    },
    marcheazăProgres() { reset(); return stare(); },
    stare,
  };
}
