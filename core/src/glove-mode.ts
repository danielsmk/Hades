// Mod mănușă (interfață de muncă): ținte uriașe, zero tastare, doar
// aprobă/respinge/amână, rezumat la ieșirea din parcare. Logică pură, timp
// injectat, fără dependențe.
// Limite declarate: nu randează UI și nu citește atingeri — dă specificația
// de ținte și mașina de stare; randarea/gesturile sunt ale aplicației.

export type ActiuneManusa = "aproba" | "respinge" | "amana";

export interface SpecificatieInterfata {
  dimensiuneTintaMinPx: number;
  spatiuIntreTintePx: number;
  dimensiuneFontMinPx: number;
  campuriTextPermise: false;
  actiuniPermise: ActiuneManusa[];
  eticheteActiuni: Record<ActiuneManusa, string>;
}

export const SPECIFICATIE: SpecificatieInterfata = {
  dimensiuneTintaMinPx: 120, // uriaș, utilizabil cu mănușă
  spatiuIntreTintePx: 24,
  dimensiuneFontMinPx: 28,
  campuriTextPermise: false,
  actiuniPermise: ["aproba", "respinge", "amana"],
  eticheteActiuni: { aproba: "APROBĂ", respinge: "RESPINGE", amana: "AMÂNĂ" },
};

/** Orice țintă sub minim e respinsă (fail-closed la nivel de specificație). */
export function tintaValida(dimensiunePx: number): boolean {
  return Number.isFinite(dimensiunePx) && dimensiunePx >= SPECIFICATIE.dimensiuneTintaMinPx;
}

export interface ElementDecizie {
  id: string;
  titlu: string;
  marime: "mica" | "mare"; // „mare" nu se aprobă cu mănușa, doar se amână
}

export interface Decizie {
  id: string;
  titlu: string;
  actiune: ActiuneManusa;
  laMs: number;
}

export interface StareManusa {
  activ: boolean;
  inceputLaMs: number | null;
  coada: ElementDecizie[]; // rămase de decis, în ordine
  decizii: Decizie[];
}

export interface RezumatIesire {
  eticheta: string;
  aprobate: string[];
  respinse: string[];
  amanate: string[];
  ramaseNedecise: string[];
}

const timpValid = (t: number): boolean => Number.isFinite(t) && t >= 0;

export function stareInitiala(): StareManusa {
  return { activ: false, inceputLaMs: null, coada: [], decizii: [] };
}

export function porneste(
  elemente: ElementDecizie[],
  acumMs: number,
): { stare: StareManusa; pornit: boolean; eticheta: string } {
  if (!timpValid(acumMs) || !Array.isArray(elemente)) {
    return { stare: stareInitiala(), pornit: false, eticheta: "Refuzat: timp sau listă invalidă (fail-closed)." };
  }
  const iduri = new Set<string>();
  for (const e of elemente) {
    if (!e || typeof e.id !== "string" || e.id.trim() === "" || e.id.trim() !== e.id ||
        typeof e.titlu !== "string" || e.titlu.trim() === "" ||
        (e.marime !== "mica" && e.marime !== "mare") || iduri.has(e.id)) {
      return { stare: stareInitiala(), pornit: false, eticheta: "Refuzat: element invalid, id cu spații la capete sau id duplicat în coadă." };
    }
    iduri.add(e.id);
  }
  return {
    stare: { activ: true, inceputLaMs: acumMs, coada: [...elemente], decizii: [] },
    pornit: true,
    eticheta: `Mod mănușă activ: ${elemente.length} decizii, ținte de ${SPECIFICATIE.dimensiuneTintaMinPx}px, zero tastare.`,
  };
}

export function curent(stare: StareManusa): ElementDecizie | null {
  return stare.activ && stare.coada.length > 0 ? stare.coada[0] : null;
}

/** Zero tastare: orice încercare de introducere text e blocată. */
export function incearcaTastare(stare: StareManusa): { permis: false; eticheta: string } {
  return {
    permis: false,
    eticheta: stare.activ
      ? "Blocat: în modul mănușă nu se tastează; doar APROBĂ / RESPINGE / AMÂNĂ."
      : "Modul mănușă e inactiv.",
  };
}

export interface RezultatDecizie {
  stare: StareManusa;
  acceptata: boolean;
  eticheta: string;
  urmatorul: ElementDecizie | null;
}

export function decide(stare: StareManusa, actiune: ActiuneManusa, acumMs: number): RezultatDecizie {
  const respins = (eticheta: string): RezultatDecizie => ({
    stare, acceptata: false, eticheta, urmatorul: curent(stare),
  });
  if (!stare.activ) return respins("Refuzat: modul mănușă e inactiv.");
  if (!SPECIFICATIE.actiuniPermise.includes(actiune)) {
    return respins("Refuzat: acțiune necunoscută; permise doar aprobă/respinge/amână.");
  }
  if (!timpValid(acumMs)) return respins("Refuzat: timp invalid (fail-closed).");
  const element = stare.coada[0];
  if (!element) return respins("Coada e goală; nimic de decis.");
  if (actiune === "aproba" && element.marime === "mare") {
    return respins("Blocat: decizie mare — nu se aprobă cu mănușa; amână pentru ecran normal.");
  }
  const noua: StareManusa = {
    ...stare,
    coada: stare.coada.slice(1), // amânatul iese din sesiune, nu revine în buclă
    decizii: [...stare.decizii, { id: element.id, titlu: element.titlu, actiune, laMs: acumMs }],
  };
  return {
    stare: noua,
    acceptata: true,
    eticheta: `${SPECIFICATIE.eticheteActiuni[actiune]}: ${element.titlu}`,
    urmatorul: curent(noua),
  };
}

/** Ieșirea din parcare: rezumat complet, starea se închide. */
export function opreste(
  stare: StareManusa,
  acumMs: number,
): { stare: StareManusa; rezumat: RezumatIesire | null; eticheta: string } {
  if (!stare.activ) return { stare, rezumat: null, eticheta: "Modul mănușă nu era activ." };
  if (!timpValid(acumMs)) {
    return { stare, rezumat: null, eticheta: "Refuzat: timp invalid, modul mănușă rămâne activ." };
  }
  const titluri = (a: ActiuneManusa) => stare.decizii.filter((d) => d.actiune === a).map((d) => d.titlu);
  const rezumat: RezumatIesire = {
    eticheta: "Rezumat la ieșirea din parcare",
    aprobate: titluri("aproba"),
    respinse: titluri("respinge"),
    amanate: titluri("amana"),
    ramaseNedecise: stare.coada.map((e) => e.titlu),
  };
  return {
    stare: stareInitiala(),
    rezumat,
    eticheta: `Mod mănușă oprit: ${rezumat.aprobate.length} aprobate, ${rezumat.respinse.length} respinse, ${rezumat.amanate.length} amânate, ${rezumat.ramaseNedecise.length} rămase.`,
  };
}
