// Mod Oboseală (2026-12-21): un tap, răspunsuri în 3 rânduri —
// concluzie + cifra-cheie + pasul următor, detaliul pliat, numerele
// păstrate exact. Logică pură, timp injectat, fără dependențe.
// Limite declarate: nu rezumă text liber (primește răspuns structurat
// de la apelant; câmpul lipsă nu se inventează, linia pur și simplu
// nu apare); nu detectează oboseala — starea e setată de Lord/app;
// expirarea e verificată la citire, nu de un timer de fundal.

export interface StareOboseala {
  activ: boolean;
  pornitLaMs: number | null;
  expiraLaMs: number | null;
}

export interface RaspunsStructurat {
  concluzie: string;
  cifraCheie?: string; // ex. „60/61 fișiere, 0 regresii"
  pasUrmator?: string;
  detaliu?: string;
}

export interface RaspunsFormatat {
  modOboseala: boolean;
  chip: string; // „OBOSEALĂ" sau gol
  linii: string[]; // max 3 în mod oboseală
  detaliuPliat: string | null; // null = nimic de pliat
  etichetaDetaliu: string; // „Detalii (pliate)" sau gol
}

export const DURATA_IMPLICITA_MS = 4 * 60 * 60 * 1000; // o tură de seară
const MAX_CONCLUZIE = 140;
const MAX_PAS = 120;

export function stareInitiala(): StareOboseala {
  return { activ: false, pornitLaMs: null, expiraLaMs: null };
}

function timpValid(ms: number): boolean {
  return Number.isFinite(ms) && ms >= 0;
}

/** Pornește modul; re-pornirea prelungește expirarea, nu resetează startul. */
export function porneste(
  stare: StareOboseala,
  acumMs: number,
  durataMs: number = DURATA_IMPLICITA_MS,
): StareOboseala {
  if (!timpValid(acumMs) || !Number.isFinite(durataMs) || durataMs <= 0) {
    return stare;
  }
  return {
    activ: true,
    pornitLaMs: stare.activ && stare.pornitLaMs !== null ? stare.pornitLaMs : acumMs,
    expiraLaMs: acumMs + durataMs,
  };
}

export function opreste(): StareOboseala {
  return stareInitiala();
}

/** Activ doar dacă pornit și neexpirat la momentul citirii. */
export function esteActiv(stare: StareOboseala, acumMs: number): boolean {
  if (!stare.activ || !timpValid(acumMs)) return false;
  return stare.expiraLaMs === null || acumMs < stare.expiraLaMs;
}

function taie(text: string, max: number): string {
  const curat = text.replace(/\s+/g, " ").trim();
  if (curat.length <= max) return curat;
  return `${curat.slice(0, max - 1).trimEnd()}…`;
}

/**
 * Formatează răspunsul. În mod oboseală: max 3 linii, cifra-cheie
 * exactă (niciodată tăiată — numerele nu se pierd), detaliul pliat.
 * În afara modului: răspunsul întreg, fără chip, fără pliere.
 */
export function formateaza(
  stare: StareOboseala,
  raspuns: RaspunsStructurat,
  acumMs: number,
): RaspunsFormatat {
  // Răspunsul poate veni corupt: non-obiect/null = gol, câmp non-string = "".
  // SAFETY: apelantul poate trimite date corupte la runtime, deși tipul
  // declară RaspunsStructurat; orice valoare e tratată ca obiect aiurit, cu câmpuri verificate.
  const sursa: Partial<Record<string, unknown>> =
    raspuns !== null && typeof raspuns === "object" ? (raspuns as unknown as Record<string, unknown>) : {};
  const text = (v: unknown): string => (typeof v === "string" ? v : "");
  const concluzie = text(sursa.concluzie).trim();
  // cifra-cheie: newline-urile devin spații ca să nu spargă plafonul de
  // 3 linii reale; numerele rămân exact cum au venit (fără tăiere).
  const cifra = text(sursa.cifraCheie).replace(/\s+/g, " ").trim();
  const pas = text(sursa.pasUrmator).trim();
  const detaliu = text(sursa.detaliu).trim();

  if (!esteActiv(stare, acumMs)) {
    const linii = [concluzie, cifra, pas, detaliu]
      .flatMap((l) => l.split(/\r?\n/).map((x) => x.trim()).filter((x) => x.length > 0));
    return { modOboseala: false, chip: "", linii, detaliuPliat: null, etichetaDetaliu: "" };
  }

  const linii: string[] = [];
  if (concluzie) linii.push(taie(concluzie, MAX_CONCLUZIE));
  if (cifra) linii.push(cifra); // exactă, oricât de lungă
  if (pas) linii.push(`Pas: ${taie(pas, MAX_PAS)}`);

  return {
    modOboseala: true,
    chip: "OBOSEALĂ",
    linii: linii.slice(0, 3),
    detaliuPliat: detaliu ? detaliu : null,
    etichetaDetaliu: detaliu ? "Detalii (pliate)" : "",
  };
}

/** Linia de stare pentru card: cât mai ține modul, spus cinstit. */
export function etichetaStare(stare: StareOboseala, acumMs: number): string {
  if (!esteActiv(stare, acumMs)) return "Mod Oboseală oprit.";
  if (stare.expiraLaMs === null) return "Mod Oboseală pornit, fără expirare.";
  const minute = Math.max(1, Math.round((stare.expiraLaMs - acumMs) / 60000));
  return minute < 60
    ? `Mod Oboseală pornit, mai ține ~${minute} min.`
    : `Mod Oboseală pornit, mai ține ~${Math.round(minute / 60)} h.`;
}
