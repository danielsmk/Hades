// Coadă de decizii: un singur card activ, ordonat după câte misiuni
// deblochează. Restul sunt parcate vizibil, fără nagging (notifica=false).
// Amânarea e explicită și doar pentru cardul activ. Stare imuabilă.

export interface Decizie {
  id: string;
  titlu: string;
  /** Misiunile pe care le deblochează decizia (id-uri) sau numărul lor. */
  misiuniDeblocate: readonly string[] | number;
  creatLaMs: number;
}

export interface DecizieInCoada extends Decizie {
  misiuniDeblocate: readonly string[] | number;
  amanataPanaLaMs?: number;
  motivAmanare?: string;
  rezolvata: boolean;
}

export interface CoadaDecizii {
  decizii: readonly DecizieInCoada[];
}

export interface CardDecizie {
  id: string;
  titlu: string;
  eticheta: string;
  misiuniDeblocate: number;
  /** Cardul activ poate cere atenție; cele parcate niciodată. */
  notifica: boolean;
  amanataPanaLaMs?: number;
  motivParcare?: string;
}

export type RezultatCoada =
  | { ok: true; eticheta: string; coada: CoadaDecizii }
  | { ok: false; eticheta: string; motiv: string; coada: CoadaDecizii };

export function numarMisiuni(d: Decizie): number {
  return Array.isArray(d.misiuniDeblocate)
    ? d.misiuniDeblocate.length : (d.misiuniDeblocate as number);
}

export function creeazaCoada(): CoadaDecizii {
  return { decizii: [] };
}

function decizieValida(d: Decizie & { amanataPanaLaMs?: number }): string | undefined {
  if (!d.id?.trim()) return "Decizia are nevoie de un id";
  if (!d.titlu?.trim()) return "Decizia are nevoie de un titlu";
  if (!Number.isFinite(d.creatLaMs)) return "Momentul creării e necunoscut";
  if (d.amanataPanaLaMs !== undefined && !Number.isFinite(d.amanataPanaLaMs))
    return "Momentul amânării trebuie să fie finit";
  const n = numarMisiuni(d);
  if (!Number.isInteger(n) || n < 0)
    return "Numărul de misiuni deblocate trebuie să fie întreg ≥ 0";
  if (Array.isArray(d.misiuniDeblocate) &&
      !d.misiuniDeblocate.every((m) => typeof m === "string" && m.trim()))
    return "Misiunile deblocate trebuie să fie id-uri nevide";
  return undefined;
}

export function adaugaDecizie(coada: CoadaDecizii, decizie: Decizie): RezultatCoada {
  const invalid = decizieValida(decizie);
  if (invalid) return { ok: false, eticheta: "Decizie respinsă", motiv: invalid, coada };
  // id-ul e cheie istorică: nu se reutilizează nici după rezolvare.
  if (coada.decizii.some((d) => d.id === decizie.id))
    return { ok: false, eticheta: "Decizie respinsă",
      motiv: `Id-ul „${decizie.id}” e deja folosit`, coada };
  return {
    ok: true, eticheta: "Decizie adăugată",
    coada: { decizii: [...coada.decizii, { ...decizie, rezolvata: false }] },
  };
}

/** Ordonare: mai multe misiuni deblocate întâi, apoi cea mai veche, apoi id. */
function ordonate(decizii: readonly DecizieInCoada[]): DecizieInCoada[] {
  return [...decizii].sort((a, b) =>
    numarMisiuni(b) - numarMisiuni(a) ||
    a.creatLaMs - b.creatLaMs ||
    a.id.localeCompare(b.id));
}

function eligibile(coada: CoadaDecizii, acumMs: number): DecizieInCoada[] {
  if (!Number.isFinite(acumMs)) return []; // timp necunoscut = nimic activ
  return ordonate(coada.decizii.filter((d) =>
    !d.rezolvata && (d.amanataPanaLaMs === undefined || d.amanataPanaLaMs <= acumMs)));
}

function card(d: DecizieInCoada, activ: boolean, motivParcare?: string): CardDecizie {
  return {
    id: d.id, titlu: d.titlu,
    eticheta: activ ? "Decizie activă" : "Decizie parcată",
    misiuniDeblocate: numarMisiuni(d), notifica: activ,
    ...(d.amanataPanaLaMs !== undefined
      ? { amanataPanaLaMs: d.amanataPanaLaMs } : {}),
    ...(motivParcare ? { motivParcare } : {}),
  };
}

/** Singurul card activ, sau undefined dacă toate sunt parcate/amânate. */
export function cardActiv(coada: CoadaDecizii, acumMs: number): CardDecizie | undefined {
  const prima = eligibile(coada, acumMs)[0];
  return prima ? card(prima, true) : undefined;
}

/** Toate celelalte decizii nerezolvate, vizibile, fără nagging. */
export function deciziiParcate(coada: CoadaDecizii, acumMs: number): CardDecizie[] {
  if (!Number.isFinite(acumMs)) return [];
  const activId = cardActiv(coada, acumMs)?.id;
  return ordonate(coada.decizii.filter((d) => !d.rezolvata && d.id !== activId))
    .map((d) => card(d, false,
      d.amanataPanaLaMs !== undefined && d.amanataPanaLaMs > acumMs
        ? `Amânată explicit${d.motivAmanare ? `: ${d.motivAmanare}` : ""}`
        : "În așteptare, după cardul activ"));
}

export function rezolvaDecizie(
  coada: CoadaDecizii, id: string, acumMs: number,
): RezultatCoada {
  if (typeof id !== "string" || !id.trim())
    return { ok: false, eticheta: "Rezolvare refuzată",
      motiv: "Id lipsă", coada };
  const activ = cardActiv(coada, acumMs);
  if (!activ || activ.id !== id)
    return { ok: false, eticheta: "Rezolvare refuzată",
      motiv: "Doar cardul activ poate fi rezolvat", coada };
  return {
    ok: true, eticheta: "Decizie rezolvată",
    coada: { decizii: coada.decizii.map((d) =>
      d.id === id && !d.rezolvata ? { ...d, rezolvata: true } : d) },
  };
}

/** Amânare explicită a cardului activ; următoarea decizie devine activă. */
export function amanaDecizie(
  coada: CoadaDecizii, id: string, acumMs: number,
  durataMs: number, motiv?: string,
): RezultatCoada {
  if (typeof id !== "string" || !id.trim())
    return { ok: false, eticheta: "Amânare refuzată",
      motiv: "Id lipsă", coada };
  const activ = cardActiv(coada, acumMs);
  if (!activ || activ.id !== id)
    return { ok: false, eticheta: "Amânare refuzată",
      motiv: "Doar cardul activ poate fi amânat", coada };
  if (!Number.isFinite(durataMs) || durataMs <= 0)
    return { ok: false, eticheta: "Amânare refuzată",
      motiv: "Durata amânării trebuie să fie pozitivă", coada };
  return {
    ok: true, eticheta: "Decizie amânată",
    coada: { decizii: coada.decizii.map((d) => d.id === id && !d.rezolvata
      ? { ...d, amanataPanaLaMs: acumMs + durataMs,
          ...(motiv ? { motivAmanare: motiv } : {}) }
      : d) },
  };
}
