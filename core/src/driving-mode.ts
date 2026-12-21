// Mod condus: aprobări blocate, citibile doar titlu + urgență, restul parcat
// cu rezumat la oprire. Logică pură, timp injectat, fără dependențe.
// Limite declarate: nu detectează condusul real (fără GPS/viteză/senzori) —
// starea e setată de apelant; nu citește cu voce (TTS e în afara modulului).

export type Urgenta = "mica" | "medie" | "mare" | "critica";
export type MarimeDecizie = "mica" | "mare";

export interface ElementPrimit {
  id: string;
  titlu: string;
  urgenta: Urgenta;
  marime: MarimeDecizie;
  detaliu: string; // nu se expune niciodată în mers
}

export interface ElementParcat extends ElementPrimit {
  primitLaMs: number;
  cereAprobare: boolean;
}

export interface StareCondus {
  activ: boolean;
  inceputLaMs: number | null;
  parcate: ElementParcat[];
}

/** Singurul lucru citibil în mers: titlu + urgență. Fără detaliu. */
export interface CitibilInMers {
  id: string;
  titlu: string;
  urgenta: Urgenta;
  eticheta: string;
}

export interface RezultatPrimire {
  stare: StareCondus;
  acceptat: boolean;
  citibil: CitibilInMers | null;
  eticheta: string;
}

export interface RezultatAprobare {
  stare: StareCondus;
  permis: boolean;
  parcat: boolean;
  eticheta: string;
}

export interface RezumatOprire {
  eticheta: string;
  totalParcate: number;
  peUrgenta: Record<Urgenta, number>;
  aprobariParcate: number;
  /** Titluri ordonate: critica întâi, apoi ordinea sosirii. */
  titluri: { id: string; titlu: string; urgenta: Urgenta; cereAprobare: boolean }[];
}

const URGENTE: Urgenta[] = ["mica", "medie", "mare", "critica"];
const RANG: Record<Urgenta, number> = { mica: 0, medie: 1, mare: 2, critica: 3 };
const ETICHETA_URGENTA: Record<Urgenta, string> = {
  mica: "urgență mică",
  medie: "urgență medie",
  mare: "urgență mare",
  critica: "urgență critică",
};

const timpValid = (t: number): boolean => Number.isFinite(t) && t >= 0;
const parcateValide = (stare: StareCondus): boolean => Array.isArray(stare?.parcate);

export function stareInitiala(): StareCondus {
  return { activ: false, inceputLaMs: null, parcate: [] };
}

export function porneste(stare: StareCondus, acumMs: number): { stare: StareCondus; eticheta: string } {
  if (!timpValid(acumMs)) return { stare, eticheta: "Refuzat: timp invalid." };
  if (stare.activ) return { stare, eticheta: "Modul condus e deja activ." };
  return {
    stare: { activ: true, inceputLaMs: acumMs, parcate: stare.parcate },
    eticheta: "Mod condus activ: aprobările sunt blocate, se citește doar titlul și urgența.",
  };
}

function elementValid(e: ElementPrimit): boolean {
  return (
    typeof e?.id === "string" && e.id.trim() !== "" &&
    typeof e.titlu === "string" && e.titlu.trim() !== "" &&
    URGENTE.includes(e.urgenta) &&
    (e.marime === "mica" || e.marime === "mare") &&
    typeof e.detaliu === "string"
  );
}

export function primeste(stare: StareCondus, element: ElementPrimit, acumMs: number): RezultatPrimire {
  if (!parcateValide(stare)) {
    return { stare, acceptat: false, citibil: null, eticheta: "Refuzat: stare coruptă (parcate invalide), fail-closed." };
  }
  if (!elementValid(element) || !timpValid(acumMs)) {
    return { stare, acceptat: false, citibil: null, eticheta: "Refuzat: element sau timp invalid (fail-closed)." };
  }
  if (stare.parcate.some((p) => p.id === element.id)) {
    return { stare, acceptat: false, citibil: null, eticheta: "Refuzat: element deja parcat (id duplicat)." };
  }
  const citibil: CitibilInMers = {
    id: element.id,
    titlu: element.titlu,
    urgenta: element.urgenta,
    eticheta: `${element.titlu} — ${ETICHETA_URGENTA[element.urgenta]}`,
  };
  if (!stare.activ) {
    return { stare, acceptat: true, citibil, eticheta: "Primit (mod condus inactiv, detaliul e disponibil apelantului)." };
  }
  const parcat: ElementParcat = { ...element, primitLaMs: acumMs, cereAprobare: false };
  return {
    stare: { ...stare, parcate: [...stare.parcate, parcat] },
    acceptat: true,
    citibil,
    eticheta: "Parcat până la oprire; în mers se citește doar titlul și urgența.",
  };
}

/** În mers nicio aprobare nu trece — cu atât mai puțin una mare. */
export function incearcaAprobare(
  stare: StareCondus,
  element: ElementPrimit,
  acumMs: number,
): RezultatAprobare {
  if (!parcateValide(stare)) {
    return { stare, permis: false, parcat: false, eticheta: "Refuzat: stare coruptă (parcate invalide), fail-closed." };
  }
  if (!elementValid(element) || !timpValid(acumMs)) {
    return { stare, permis: false, parcat: false, eticheta: "Refuzat: element sau timp invalid (fail-closed)." };
  }
  if (!stare.activ) {
    return { stare, permis: true, parcat: false, eticheta: "Permis: modul condus e inactiv (aprobarea propriu-zisă e la apelant)." };
  }
  if (stare.parcate.some((p) => p.id === element.id)) {
    return { stare, permis: false, parcat: true, eticheta: "Aprobare deja parcată; nimic nu se aprobă din mers." };
  }
  const parcat: ElementParcat = { ...element, primitLaMs: acumMs, cereAprobare: true };
  return {
    stare: { ...stare, parcate: [...stare.parcate, parcat] },
    permis: false,
    parcat: true,
    eticheta:
      element.marime === "mare"
        ? "Blocat: nimic mare nu se aprobă din mers; cererea e parcată până la oprire."
        : "Blocat: aprobările sunt oprite în mers; cererea e parcată până la oprire.",
  };
}

export function poateAproba(stare: StareCondus, _marime: MarimeDecizie): boolean {
  return !stare.activ;
}

export function opreste(stare: StareCondus, acumMs: number): { stare: StareCondus; rezumat: RezumatOprire; eticheta: string } {
  if (!parcateValide(stare)) {
    // Stare coruptă: nu atingem starea, refuzăm explicit.
    return { stare, rezumat: rezumatDin(stare), eticheta: "Refuzat: stare coruptă (parcate invalide), modul condus rămâne activ." };
  }
  if (!timpValid(acumMs)) {
    // Fail-closed: fără timp valid nu ieșim din modul condus.
    // Rezumatul arată parcatele reale, nu un gol mincinos.
    return { stare, rezumat: rezumatDin(stare), eticheta: "Refuzat: timp invalid, modul condus rămâne activ." };
  }
  const rezumat = rezumatDin(stare);
  return {
    stare: stareInitiala(),
    rezumat,
    eticheta: `Mod condus oprit. ${rezumat.totalParcate} elemente parcate, ${rezumat.aprobariParcate} cereri de aprobare așteaptă.`,
  };
}

function rezumatDin(stare: StareCondus): RezumatOprire {
  const parcate = Array.isArray(stare?.parcate) ? stare.parcate : [];
  const ordonate = [...parcate].sort(
    (a, b) => (RANG[b.urgenta] ?? 0) - (RANG[a.urgenta] ?? 0) || a.primitLaMs - b.primitLaMs,
  );
  const peUrgenta: Record<Urgenta, number> = { mica: 0, medie: 0, mare: 0, critica: 0 };
  for (const p of parcate) peUrgenta[p.urgenta] += 1;
  return {
    eticheta: "Rezumat la oprire: ce a fost parcat în mers",
    totalParcate: parcate.length,
    peUrgenta,
    aprobariParcate: parcate.filter((p) => p.cereAprobare).length,
    titluri: ordonate.map((p) => ({ id: p.id, titlu: p.titlu, urgenta: p.urgenta, cereAprobare: p.cereAprobare })),
  };
}
