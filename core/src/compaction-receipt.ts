// compaction-receipt.ts — chitanță de compactare: păstrat / rezumat / aruncat,
// cu restaurare după id. Regulile, deciziile și numerele sunt protejate.
import { createHash } from "node:crypto";

export type FelFragment = "regulă" | "decizie" | "număr" | "text" | "cod" | "altul";
export type Soartă = "păstrat" | "rezumat" | "aruncat";

export const FELURI_PROTEJATE: readonly FelFragment[] = ["regulă", "decizie", "număr"];

export interface Fragment {
  id: string;
  fel: FelFragment;
  conținut: string;
  soartă: Soartă;
  rezumat?: string;            // obligatoriu dacă soarta e „rezumat”
  /** Marcaj explicit că un fragment protejat poate cădea (rezumat/aruncat). */
  marcatPentruCădere?: boolean;
}

export interface LinieChitanță {
  id: string;
  fel: FelFragment;
  soartă: Soartă;
  protejat: boolean;
  marcat: boolean;
  hashConținut: string;
  caractere: number;
  rezumat: string | null;
}

export interface ChitanțăCompactare {
  id: string;
  la: string;
  linii: LinieChitanță[];
  total: number;
  păstrate: number;
  rezumate: number;
  aruncate: number;
  protejateCăzuteCuMarcaj: number;
  etichetă: string;
}

export interface Compactator {
  compactează(fragmente: Fragment[]): ChitanțăCompactare;
  /** Conținutul original, chiar dacă fragmentul a fost rezumat/aruncat. */
  restaurează(id: string): string;
  chitanțe(): ChitanțăCompactare[];
}

export function creeazăCompactator(opțiuni: { acum?: () => number } = {}): Compactator {
  const acum = opțiuni.acum ?? (() => Date.now());
  const arhivă = new Map<string, string>();       // id -> conținut original
  const toate: ChitanțăCompactare[] = [];
  let contor = 0;

  return {
    compactează(fragmente) {
      // Fail-closed: validăm tot înainte de a arhiva/înregistra ceva.
      if (!Array.isArray(fragmente) || fragmente.length === 0)
        throw new Error("Niciun fragment de compactat: refuz.");
      // Ceasul se validează complet aici: finit SI în intervalul Date valid,
      // altfel arhiva/chitanțele rămân neatinse.
      const timp = acum();
      const data = new Date(timp);
      if (!Number.isFinite(timp) || !Number.isFinite(data.getTime()))
        throw new Error(`Ceas invalid (acum() = ${String(timp)}): refuz.`);
      // Data ISO se calculează o singură dată, înainte de arhivare.
      const la = data.toISOString();
      const văzute = new Set<string>();
      for (const f of fragmente) {
        if (!f.id?.trim()) throw new Error("Fragment fără id: refuz.");
        if (văzute.has(f.id) || arhivă.has(f.id))
          throw new Error(`Id duplicat: ${f.id} (restaurarea ar deveni ambiguă).`);
        văzute.add(f.id);
        if (!["regulă", "decizie", "număr", "text", "cod", "altul"].includes(f.fel))
          throw new Error(`Fel necunoscut la ${f.id}: ${String(f.fel)}`);
        if (!["păstrat", "rezumat", "aruncat"].includes(f.soartă))
          throw new Error(`Soartă necunoscută la ${f.id}: ${String(f.soartă)}`);
        if (typeof f.conținut !== "string" || f.conținut.length === 0)
          throw new Error(`Conținut gol la ${f.id}: refuz.`);
        if (f.soartă === "rezumat" && !f.rezumat?.trim())
          throw new Error(`Fragmentul ${f.id} e „rezumat” dar n-are rezumat: refuz.`);
        const protejat = FELURI_PROTEJATE.includes(f.fel);
        if (protejat && f.soartă !== "păstrat" && f.marcatPentruCădere !== true)
          throw new Error(
            `Fragment protejat (${f.fel}) „${f.id}” nu cade (${f.soartă}) fără marcaj explicit.`);
      }

      const linii: LinieChitanță[] = fragmente.map((f) => ({
        id: f.id, fel: f.fel, soartă: f.soartă,
        protejat: FELURI_PROTEJATE.includes(f.fel),
        marcat: f.marcatPentruCădere === true,
        hashConținut: createHash("sha256").update(f.conținut).digest("hex"),
        caractere: f.conținut.length,
        rezumat: f.soartă === "rezumat" ? f.rezumat!.trim() : null,
      }));
      for (const f of fragmente) arhivă.set(f.id, f.conținut);

      const numără = (s: Soartă) => linii.filter((l) => l.soartă === s).length;
      const chitanță: ChitanțăCompactare = {
        id: `compactare-${++contor}`,
        la,
        linii,
        total: linii.length,
        păstrate: numără("păstrat"),
        rezumate: numără("rezumat"),
        aruncate: numără("aruncat"),
        protejateCăzuteCuMarcaj: linii.filter((l) => l.protejat && l.soartă !== "păstrat").length,
        etichetă: "",
      };
      chitanță.etichetă =
        `${chitanță.păstrate} păstrate, ${chitanță.rezumate} rezumate, ${chitanță.aruncate} aruncate` +
        (chitanță.protejateCăzuteCuMarcaj
          ? `; ${chitanță.protejateCăzuteCuMarcaj} protejate căzute cu marcaj` : "; nimic protejat căzut");
      toate.push(chitanță);
      return structuredClone(chitanță);
    },
    restaurează(id) {
      const conținut = arhivă.get(id);
      if (conținut === undefined) throw new Error(`Fragment necunoscut, nu pot restaura: ${id}`);
      return conținut;
    },
    chitanțe: () => structuredClone(toate),
  };
}
