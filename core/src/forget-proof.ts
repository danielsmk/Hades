// forget-proof.ts — ștergere verificată pe straturi, prin probe injectate.
// Pur: modulul nu atinge niciun strat; apelantul injectează probele.
// Verde doar dacă termenul e absent peste tot. Probă lipsă/eroare = ne-verificat, nu verde.

export type Strat = "vault" | "index" | "snapshot" | "cache";

export const STRATURI: readonly Strat[] = ["vault", "index", "snapshot", "cache"];

export const ETICHETE_STRAT: Record<Strat, string> = {
  vault: "vault (sursa de adevăr)",
  index: "index semantic",
  snapshot: "snapshot / copie de siguranță",
  cache: "cache",
};

/** Întoarce true dacă termenul încă există în strat. Poate fi sincronă sau async. */
export type ProbaStrat = (termen: string) => boolean | Promise<boolean>;

export type StareStrat = "absent" | "prezent" | "ne-verificat";

export interface RezultatStrat {
  strat: Strat;
  eticheta: string;
  stare: StareStrat;
  detaliu: string;
}

export interface DovadaStergere {
  /** true doar dacă absent în toate cele 4 straturi, toate verificate. */
  verde: boolean;
  stare: "absent peste tot" | "încă prezent" | "ne-verificat";
  termen: string;
  straturi: RezultatStrat[];
  /** Copiile vinovate, numite explicit. */
  vinovate: Strat[];
  neverificate: Strat[];
  verificatLa: number;
}

export async function verificaStergere(input: {
  termen: string;
  probe: Partial<Record<Strat, ProbaStrat>>;
  acum: number;
}): Promise<DovadaStergere> {
  const termen = typeof input?.termen === "string" ? input.termen.trim() : "";
  const straturi: RezultatStrat[] = [];
  const acum = input?.acum;
  const timpValid = typeof acum === "number" && Number.isFinite(acum) && acum >= 0;

  if (!timpValid) {
    // Timp invalid: nu chemăm probele, nimic verificat.
    for (const strat of STRATURI) {
      straturi.push({
        strat,
        eticheta: ETICHETE_STRAT[strat],
        stare: "ne-verificat",
        detaliu: "Timp invalid — nu se verifică.",
      });
    }
    return {
      verde: false,
      stare: "ne-verificat",
      termen,
      straturi,
      vinovate: [],
      neverificate: [...STRATURI],
      verificatLa: acum,
    };
  }

  for (const strat of STRATURI) {
    const eticheta = ETICHETE_STRAT[strat];
    if (!termen) {
      straturi.push({ strat, eticheta, stare: "ne-verificat", detaliu: "Termen gol — nimic de verificat." });
      continue;
    }
    const proba = input.probe?.[strat];
    if (typeof proba !== "function") {
      straturi.push({ strat, eticheta, stare: "ne-verificat", detaliu: "Probă lipsă pentru acest strat." });
      continue;
    }
    try {
      const prezent = await proba(termen);
      if (typeof prezent !== "boolean") {
        straturi.push({ strat, eticheta, stare: "ne-verificat", detaliu: "Proba n-a întors true/false." });
      } else if (prezent) {
        straturi.push({ strat, eticheta, stare: "prezent", detaliu: `Termenul încă există în ${eticheta}.` });
      } else {
        straturi.push({ strat, eticheta, stare: "absent", detaliu: `Absent din ${eticheta}.` });
      }
    } catch (e) {
      straturi.push({
        strat,
        eticheta,
        stare: "ne-verificat",
        detaliu: `Proba a eșuat: ${e instanceof Error ? e.message : String(e)}`,
      });
    }
  }

  const vinovate = straturi.filter((s) => s.stare === "prezent").map((s) => s.strat);
  const neverificate = straturi.filter((s) => s.stare === "ne-verificat").map((s) => s.strat);
  const verde = vinovate.length === 0 && neverificate.length === 0 && termen.length > 0;

  return {
    verde,
    stare: verde ? "absent peste tot" : vinovate.length ? "încă prezent" : "ne-verificat",
    termen,
    straturi,
    vinovate,
    neverificate,
    verificatLa: input?.acum,
  };
}

/**
 * Normalizează pentru comparare: lowercase ro + NFD + scoate semnele combinante.
 * Așa „ş” vechi (U+015F) potrivește „ș” nou (U+0219) și „stefan” găsește „ȘTEFAN”.
 */
const normalizeaza = (text: string): string =>
  text.toLocaleLowerCase("ro").normalize("NFD").replace(/\p{M}/gu, "");

/**
 * Probă simplă peste texte deja citite de apelant (ex. conținut de fișiere).
 * Insensibilă la majuscule și la diacritice; potrivire de subșir, nu regex.
 */
export function probaDinTexte(texte: readonly string[]): ProbaStrat {
  // Listă goală / non-array = nimic verificat: fail-closed, întoarce mereu true.
  if (!Array.isArray(texte) || texte.length === 0) return () => true;
  const copii = [...texte];
  return (termen) => {
    const cautat = normalizeaza(termen);
    // Termen gol după normalizare (ex. doar semne diacritice): ne-verificat.
    if (!cautat) return true;
    return copii.some(
      (t) => typeof t === "string" && normalizeaza(t).includes(cautat),
    );
  };
}
