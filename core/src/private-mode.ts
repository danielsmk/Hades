// Mod privat: îngheață învățarea o oră. Logică pură, timp injectat (acumMs),
// fără dependențe. Fail-closed: intrare invalidă = refuz, starea rămâne.
// Limite declarate: nu oprește fizic nicio captură — e poarta de decizie;
// apelantul trebuie să întrebe `incearca(...)` înainte de orice scriere.

export const DURATA_IMPLICITA_MS = 60 * 60 * 1000; // o oră
export const DURATA_MAXIMA_MS = 24 * 60 * 60 * 1000;

export type TipInvatare = "captura" | "propunere" | "jurnal";

export interface Numaratori {
  capturiBlocate: number;
  propuneriBlocate: number;
  jurnaleBlocate: number;
}

export interface StareModPrivat {
  activ: boolean;
  inceputLaMs: number | null;
  expiraLaMs: number | null;
  numaratori: Numaratori;
}

/** Doar numărători și momente — niciodată conținut. */
export interface ChitantaFinala {
  eticheta: string;
  motiv: "expirat automat" | "oprit manual";
  inceputLaMs: number;
  incheiatLaMs: number;
  durataMs: number;
  numaratori: Numaratori;
  totalBlocate: number;
}

export interface RezultatActivare {
  stare: StareModPrivat;
  activat: boolean;
  eticheta: string;
}

export interface RezultatIncercare {
  stare: StareModPrivat;
  permis: boolean;
  eticheta: string;
  chitanta: ChitantaFinala | null; // prezentă dacă tocmai a expirat
}

export interface RezultatOprire {
  stare: StareModPrivat;
  chitanta: ChitantaFinala | null;
  eticheta: string;
}

const numaratoriZero = (): Numaratori => ({
  capturiBlocate: 0,
  propuneriBlocate: 0,
  jurnaleBlocate: 0,
});

const timpValid = (t: number): boolean => Number.isFinite(t) && t >= 0;

export function stareInitiala(): StareModPrivat {
  return { activ: false, inceputLaMs: null, expiraLaMs: null, numaratori: numaratoriZero() };
}

export function activeaza(
  stare: StareModPrivat,
  acumMs: number,
  durataMs: number = DURATA_IMPLICITA_MS,
): RezultatActivare {
  if (!timpValid(acumMs) || !Number.isFinite(durataMs) || durataMs <= 0 || durataMs > DURATA_MAXIMA_MS) {
    return { stare, activat: false, eticheta: "Refuzat: timp sau durată invalidă, modul privat nu s-a schimbat." };
  }
  // Dacă e deja activ și neexpirat, nu prelungim tăcut.
  // Fail-closed: și starea coruptă activ cu expiraLaMs null = deja activ, refuz fără reset.
  if (stare.activ && (stare.expiraLaMs === null || acumMs < stare.expiraLaMs)) {
    return { stare, activat: false, eticheta: "Modul privat e deja activ; expirarea nu se prelungește fără oprire explicită." };
  }
  return {
    stare: {
      activ: true,
      inceputLaMs: acumMs,
      expiraLaMs: acumMs + durataMs,
      numaratori: numaratoriZero(),
    },
    activat: true,
    eticheta: "Mod privat activ — învățarea e înghețată: fără captură, propuneri sau jurnal.",
  };
}

function chitanta(stare: StareModPrivat, incheiatLaMs: number, motiv: ChitantaFinala["motiv"]): ChitantaFinala {
  const inceput = stare.inceputLaMs ?? incheiatLaMs;
  const n = { ...stare.numaratori };
  return {
    eticheta: "Chitanță mod privat (doar numărători, fără conținut)",
    motiv,
    inceputLaMs: inceput,
    incheiatLaMs,
    durataMs: Math.max(0, incheiatLaMs - inceput),
    numaratori: n,
    totalBlocate: n.capturiBlocate + n.propuneriBlocate + n.jurnaleBlocate,
  };
}

/** Expirare automată: la/ după expiraLaMs starea se închide cu chitanță. */
export function verificaExpirare(stare: StareModPrivat, acumMs: number): RezultatOprire {
  if (!stare.activ || stare.expiraLaMs === null) {
    return { stare, chitanta: null, eticheta: "Mod privat inactiv." };
  }
  if (!timpValid(acumMs)) {
    // Fail-closed: timp invalid = presupunem încă activ, nu deschidem învățarea.
    return { stare, chitanta: null, eticheta: "Timp invalid: modul privat rămâne activ (fail-closed)." };
  }
  if (acumMs < stare.expiraLaMs) {
    return { stare, chitanta: null, eticheta: "Mod privat activ." };
  }
  return {
    stare: stareInitiala(),
    chitanta: chitanta(stare, stare.expiraLaMs, "expirat automat"),
    eticheta: "Modul privat a expirat automat; învățarea e din nou permisă.",
  };
}

export function opreste(stare: StareModPrivat, acumMs: number): RezultatOprire {
  if (!stare.activ) return { stare, chitanta: null, eticheta: "Modul privat nu era activ." };
  if (!timpValid(acumMs)) {
    return { stare, chitanta: null, eticheta: "Refuzat: timp invalid, modul privat rămâne activ." };
  }
  const expirat = stare.expiraLaMs !== null && acumMs >= stare.expiraLaMs;
  return {
    stare: stareInitiala(),
    chitanta: chitanta(stare, expirat ? (stare.expiraLaMs as number) : acumMs, expirat ? "expirat automat" : "oprit manual"),
    eticheta: "Mod privat oprit.",
  };
}

const ETICHETE: Record<TipInvatare, string> = {
  captura: "Captură blocată de modul privat.",
  propunere: "Propunere de memorie blocată de modul privat.",
  jurnal: "Intrare de jurnal blocată de modul privat.",
};

/** Poarta unică: întreabă înainte de captură/propunere/jurnal. */
export function incearca(stare: StareModPrivat, tip: TipInvatare, acumMs: number): RezultatIncercare {
  if (tip !== "captura" && tip !== "propunere" && tip !== "jurnal") {
    return { stare, permis: false, eticheta: "Refuzat: tip de învățare necunoscut (fail-closed).", chitanta: null };
  }
  const exp = verificaExpirare(stare, acumMs);
  if (!exp.stare.activ) {
    return { stare: exp.stare, permis: true, eticheta: "Permis: modul privat e inactiv.", chitanta: exp.chitanta };
  }
  const numaratori = { ...exp.stare.numaratori };
  if (tip === "captura") numaratori.capturiBlocate += 1;
  else if (tip === "propunere") numaratori.propuneriBlocate += 1;
  else numaratori.jurnaleBlocate += 1;
  return {
    stare: { ...exp.stare, numaratori },
    permis: false,
    eticheta: ETICHETE[tip],
    chitanta: null,
  };
}

export interface Indicator {
  vizibil: boolean;
  eticheta: string;
  ramasMs: number;
}

export function indicator(stare: StareModPrivat, acumMs: number): Indicator {
  if (!stare.activ || stare.expiraLaMs === null || !timpValid(acumMs) || acumMs >= stare.expiraLaMs) {
    // La timp invalid dar stare activă, indicatorul rămâne vizibil (fail-closed).
    if (stare.activ && !timpValid(acumMs)) {
      return { vizibil: true, eticheta: "🔒 Mod privat activ — învățarea e înghețată", ramasMs: 0 };
    }
    return { vizibil: false, eticheta: "", ramasMs: 0 };
  }
  const ramasMs = stare.expiraLaMs - acumMs;
  const minute = Math.ceil(ramasMs / 60000);
  return {
    vizibil: true,
    eticheta: `🔒 Mod privat activ — învățarea e înghețată (încă ~${minute} min)`,
    ramasMs,
  };
}
