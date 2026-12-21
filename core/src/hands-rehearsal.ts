// hands-rehearsal.ts — repetiție (dry-run) a unei secvențe de tap-uri.
// Nu execută nimic niciodată: doar numerotează țintele și verifică porțile.
// Fail-closed: inventar gol, țintă lipsă/invizibilă, ecran schimbat sau
// aprobare nelegată de hash-ul inventarului => oprire înainte de execuție.

export interface ElementEcran {
  id: string;
  eticheta: string;
  x?: number;
  y?: number;
  vizibil?: boolean; // implicit true
}

export interface InventarEcran {
  elemente: ElementEcran[];
  capturatLa?: number; // timp injectat (ms), doar informativ
}

export interface PasTap {
  tintaId: string;
  descriere?: string;
}

export interface Aprobare {
  aprobata: boolean;
  deCatre?: string;
  la?: number;
  /** Hash-ul inventarului văzut de aprobator; fără el aprobarea e invalidă. */
  hashInventar?: string;
}

export interface CerereRepetitie {
  inventar: InventarEcran;
  pasi: PasTap[];
  aprobare?: Aprobare;
  /** Hash așteptat la momentul planificării; diferit => ecran schimbat. */
  hashAsteptat?: string;
}

export interface PasNumerotat {
  numar: number;
  tintaId: string;
  eticheta: string;
  x?: number;
  y?: number;
  descriere?: string;
}

export type StareRepetitie = "oprit" | "asteapta-aprobare" | "aprobat";

export interface RezultatRepetitie {
  stare: StareRepetitie;
  eticheta: string;
  motiv?: string;
  hashInventar: string;
  pasiNumerotati: PasNumerotat[];
  /** True doar dacă toate porțile trec. Repetiția însăși nu execută. */
  executiePermisa: boolean;
  executat: false;
}

export const MAX_PASI = 50;

/** Hash determinist (FNV-1a) peste inventar, independent de ordinea elementelor. */
export function hashInventar(inventar: InventarEcran): string {
  const canon = inventar.elemente
    .map((e) => [e.id, e.eticheta, e.x ?? "", e.y ?? "", e.vizibil === false ? "0" : "1"].join("|"))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
    .join("\n");
  let h = 0x811c9dc5;
  for (let i = 0; i < canon.length; i++) {
    h ^= canon.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `inv-${h.toString(16).padStart(8, "0")}`;
}

function oprit(hash: string, motiv: string, pasi: PasNumerotat[] = []): RezultatRepetitie {
  return {
    stare: "oprit",
    eticheta: "Oprit înainte de execuție",
    motiv,
    hashInventar: hash,
    pasiNumerotati: pasi,
    executiePermisa: false,
    executat: false,
  };
}

export function repetaSecventa(cerere: CerereRepetitie): RezultatRepetitie {
  const hash = hashInventar(cerere.inventar);
  const elemente = cerere.inventar.elemente;

  if (elemente.length === 0) return oprit(hash, "inventar-ecran-gol");
  if (cerere.pasi.length === 0) return oprit(hash, "secventa-goala");
  if (cerere.pasi.length > MAX_PASI) return oprit(hash, "prea-multi-pasi");

  const dupaId = new Map<string, ElementEcran>();
  for (const e of elemente) {
    if (!e.id || !e.eticheta) return oprit(hash, "element-fara-id-sau-eticheta");
    if (dupaId.has(e.id)) return oprit(hash, `id-duplicat:${e.id}`);
    dupaId.set(e.id, e);
  }

  if (cerere.hashAsteptat !== undefined && cerere.hashAsteptat !== hash) {
    return oprit(hash, "ecran-schimbat");
  }

  const pasiNumerotati: PasNumerotat[] = [];
  for (let i = 0; i < cerere.pasi.length; i++) {
    const pas = cerere.pasi[i];
    const tinta = dupaId.get(pas.tintaId);
    if (!tinta) return oprit(hash, `tinta-lipsa-la-pasul-${i + 1}:${pas.tintaId}`, pasiNumerotati);
    if (tinta.vizibil === false) {
      return oprit(hash, `tinta-invizibila-la-pasul-${i + 1}:${pas.tintaId}`, pasiNumerotati);
    }
    pasiNumerotati.push({
      numar: i + 1,
      tintaId: tinta.id,
      eticheta: tinta.eticheta,
      x: tinta.x,
      y: tinta.y,
      descriere: pas.descriere,
    });
  }

  const aprobare = cerere.aprobare;
  // Poarta cere boolean explicit true; truthy non-boolean nu trece.
  if (!aprobare || aprobare.aprobata !== true) {
    return {
      stare: "asteapta-aprobare",
      eticheta: "Așteaptă aprobarea lui Lord",
      motiv: "aprobare-necesara",
      hashInventar: hash,
      pasiNumerotati,
      executiePermisa: false,
      executat: false,
    };
  }
  if (!aprobare.hashInventar) {
    return {
      stare: "asteapta-aprobare",
      eticheta: "Așteaptă aprobarea lui Lord",
      motiv: "aprobare-nelegata-de-ecran",
      hashInventar: hash,
      pasiNumerotati,
      executiePermisa: false,
      executat: false,
    };
  }
  if (aprobare.hashInventar !== hash) {
    return oprit(hash, "ecran-schimbat-dupa-aprobare", pasiNumerotati);
  }

  return {
    stare: "aprobat",
    eticheta: "Aprobat — repetiție încheiată, nimic executat",
    hashInventar: hash,
    pasiNumerotati,
    executiePermisa: true,
    executat: false,
  };
}
