// canary.ts — suită înghețată de cazuri, candidat vs curent.
// Pur, fără dependențe, timp injectat. Fail-closed: orice lipsă/ambiguitate blochează promovarea.

export interface CazCanar {
  id: string;
  titlu: string;
  /** Greutate la scor; implicit 1. Trebuie > 0. */
  greutate?: number;
}

export interface SuitaCanar {
  id: string;
  versiune: string;
  cazuri: readonly CazCanar[];
  inghetataLa: number;
}

export interface RezultatCaz {
  id: string;
  trecut: boolean;
}

export type StareCaz = "trecut" | "picat" | "lipsă";

export interface ComparatieCaz {
  id: string;
  titlu: string;
  curent: StareCaz;
  candidat: StareCaz;
  regresie: boolean;
  imbunatatire: boolean;
}

export interface VerdictCanar {
  promovare: "permisă" | "blocată";
  motive: string[];
  /** Scor ponderat 0..1 (trecute / total, pe greutăți). Lipsa = picat la scor. */
  scorCurent: number;
  scorCandidat: number;
  totalCazuri: number;
  cazuri: ComparatieCaz[];
  regresii: string[];
  lipsaCurent: string[];
  lipsaCandidat: string[];
  necunoscute: string[];
  verificatLa: number;
}

/** Îngheață o suită: copie adâncă + Object.freeze. Aruncă la intrare invalidă. */
export function ingheataSuita(
  id: string,
  versiune: string,
  cazuri: CazCanar[],
  acum: number,
): SuitaCanar {
  if (!id.trim()) throw new Error("Suita canar: lipsește id-ul.");
  if (!versiune.trim()) throw new Error("Suita canar: lipsește versiunea.");
  if (!Number.isFinite(acum)) throw new Error("Suita canar: timpul injectat e invalid.");
  if (!Array.isArray(cazuri) || cazuri.length === 0)
    throw new Error("Suita canar: niciun caz — suita goală nu certifică nimic.");
  const vazute = new Set<string>();
  const copii = cazuri.map((c) => {
    if (!c || !c.id?.trim() || !c.titlu?.trim())
      throw new Error("Suita canar: caz fără id sau fără titlu.");
    if (vazute.has(c.id)) throw new Error(`Suita canar: id duplicat „${c.id}”.`);
    vazute.add(c.id);
    const greutate = c.greutate ?? 1;
    if (!Number.isFinite(greutate) || greutate <= 0)
      throw new Error(`Suita canar: greutate invalidă la „${c.id}”.`);
    return Object.freeze({ id: c.id, titlu: c.titlu, greutate });
  });
  return Object.freeze({
    id,
    versiune,
    cazuri: Object.freeze(copii),
    inghetataLa: acum,
  });
}

function indexeaza(
  rezultate: RezultatCaz[],
  eticheta: string,
  motive: string[],
): Map<string, boolean> {
  const harta = new Map<string, boolean>();
  if (!Array.isArray(rezultate)) {
    motive.push(`${eticheta}: rezultatele lipsesc cu totul.`);
    return harta;
  }
  for (const r of rezultate) {
    if (!r || typeof r.id !== "string" || typeof r.trecut !== "boolean") {
      motive.push(`${eticheta}: rezultat malformat (id/trecut lipsă).`);
      continue;
    }
    if (harta.has(r.id)) motive.push(`${eticheta}: rezultat duplicat pentru „${r.id}”.`);
    harta.set(r.id, r.trecut);
  }
  return harta;
}

const rotunjeste = (n: number) => Math.round(n * 10000) / 10000;

/**
 * Compară candidatul cu curentul pe aceeași suită înghețată.
 * Blocată dacă: caz lipsă pe orice parte, id necunoscut/duplicat,
 * regresie (trecut→picat) sau scor candidat sub scorul curent.
 */
export function comparaCanar(
  suita: SuitaCanar,
  curent: RezultatCaz[],
  candidat: RezultatCaz[],
  acum: number,
): VerdictCanar {
  const motive: string[] = [];
  if (!suita || !Array.isArray(suita.cazuri) || suita.cazuri.length === 0)
    motive.push("Suita e goală sau lipsește — nimic de comparat, promovare blocată.");
  if (!Number.isFinite(acum)) motive.push("Timpul injectat e invalid.");

  const cazuriSuita = suita?.cazuri ?? [];
  // Validarea suitei înainte de scor: o suită nevalidată nu poate promova.
  const iduriSuita = new Set<string>();
  for (const c of cazuriSuita) {
    if (!c || !c.id?.trim() || !c.titlu?.trim()) {
      motive.push("Suită nevalidată: caz fără id sau fără titlu.");
      continue;
    }
    if (iduriSuita.has(c.id)) {
      motive.push(`Suită nevalidată: id duplicat „${c.id}”.`);
      continue;
    }
    iduriSuita.add(c.id);
    const greutate = c.greutate ?? 1;
    if (!Number.isFinite(greutate) || greutate <= 0)
      motive.push(`Suită nevalidată: greutate invalidă la „${c.id}”.`);
  }
  const hartaCurent = indexeaza(curent, "Curent", motive);
  const hartaCandidat = indexeaza(candidat, "Candidat", motive);

  const necunoscute = [
    ...[...hartaCurent.keys()].filter((id) => !iduriSuita.has(id)),
    ...[...hartaCandidat.keys()].filter((id) => !iduriSuita.has(id)),
  ].filter((id, i, a) => a.indexOf(id) === i);
  if (necunoscute.length)
    motive.push(`Rezultate pentru cazuri din afara suitei înghețate: ${necunoscute.join(", ")}.`);

  let greutateTotala = 0;
  let greutateCurent = 0;
  let greutateCandidat = 0;
  const cazuri: ComparatieCaz[] = [];
  const regresii: string[] = [];
  const lipsaCurent: string[] = [];
  const lipsaCandidat: string[] = [];

  for (const caz of cazuriSuita) {
    if (!caz || !caz.id?.trim() || !caz.titlu?.trim()) continue;
    const bruta = caz.greutate ?? 1;
    // Greutatea invalidă nu umflă scorul: se ignoră în numărătoare (motiv deja adăugat).
    const greutate = Number.isFinite(bruta) && bruta > 0 ? bruta : 0;
    greutateTotala += greutate;
    const areCurent = hartaCurent.has(caz.id);
    const areCandidat = hartaCandidat.has(caz.id);
    if (!areCurent) lipsaCurent.push(caz.id);
    if (!areCandidat) lipsaCandidat.push(caz.id);
    let stareCurent: StareCaz = "lipsă";
    if (areCurent) stareCurent = hartaCurent.get(caz.id) ? "trecut" : "picat";
    let stareCandidat: StareCaz = "lipsă";
    if (areCandidat) stareCandidat = hartaCandidat.get(caz.id) ? "trecut" : "picat";
    if (stareCurent === "trecut") greutateCurent += greutate;
    if (stareCandidat === "trecut") greutateCandidat += greutate;
    const regresie = stareCurent === "trecut" && stareCandidat !== "trecut";
    if (regresie) regresii.push(caz.id);
    cazuri.push({
      id: caz.id,
      titlu: caz.titlu,
      curent: stareCurent,
      candidat: stareCandidat,
      regresie,
      imbunatatire: stareCurent !== "trecut" && stareCandidat === "trecut",
    });
  }

  // Overflow de greutăți (1e308+1e308) => total infinit: scorul 0/0 ar fi permis fals.
  const totalValid = Number.isFinite(greutateTotala);
  if (!totalValid)
    motive.push("Suită nevalidată: suma greutăților nu e finită (overflow de greutate).");

  const scorBrutCurent = totalValid && greutateTotala ? rotunjeste(greutateCurent / greutateTotala) : 0;
  const scorBrutCandidat = totalValid && greutateTotala ? rotunjeste(greutateCandidat / greutateTotala) : 0;
  const scorCurent = Number.isFinite(scorBrutCurent) ? scorBrutCurent : 0;
  const scorCandidat = Number.isFinite(scorBrutCandidat) ? scorBrutCandidat : 0;

  if (lipsaCurent.length) motive.push(`Cazuri lipsă la curent: ${lipsaCurent.join(", ")}.`);
  if (lipsaCandidat.length) motive.push(`Cazuri lipsă la candidat: ${lipsaCandidat.join(", ")}.`);
  if (regresii.length) motive.push(`Regresii față de curent: ${regresii.join(", ")}.`);
  if (scorCandidat < scorCurent)
    motive.push(`Scorul candidatului (${scorCandidat}) e sub cel curent (${scorCurent}).`);

  return {
    promovare: motive.length === 0 ? "permisă" : "blocată",
    motive,
    scorCurent,
    scorCandidat,
    totalCazuri: cazuriSuita.length,
    cazuri,
    regresii,
    lipsaCurent,
    lipsaCandidat,
    necunoscute,
    verificatLa: acum,
  };
}
