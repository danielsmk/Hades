// src/shown-to.ts
// Contract pur necablat: registrul dovedește consistența înregistrărilor, NU livrarea.
// Alimentarea se face doar din punctele reale de livrare, opțional cu chitantaId din egress-ledger;
// cablarea cere gate separat.

export interface IntrareShownTo {
  factId: string;
  versiune: number;
  destinatar: string;
  suprafata: string;
  hash: string;
  chitantaId: string | null;
  primaAratareMs: number;
  ultimaAratareMs: number;
  numarAratari: number;
}

export type RezultatAratare =
  | { ok: true; intrare: IntrareShownTo; dejaInregistrat: boolean }
  | { ok: false; cod: string; motiv: string };

export type RezultatCine =
  | { ok: true; cunoscut: boolean; intrari: IntrareShownTo[] }
  | { ok: false; cod: string; motiv: string };

export type RezultatAVazut =
  | {
      ok: true;
      aVazut: boolean;
      versiuneMaxima: number | null;
      ultimaVersiune: number | null;
      ultimaAratareMs: number | null;
    }
  | { ok: false; cod: string; motiv: string };

export type RezultatExpusi =
  | {
      ok: true;
      cunoscut: boolean;
      expusi: { destinatar: string; versiuneMaximaVazuta: number; ultimaAratareMs: number }[];
    }
  | { ok: false; cod: string; motiv: string };

export type RezultatRestaurare =
  | { ok: true; registru: RegistruShownTo }
  | { ok: false; cod: string; motiv: string };

const MAX_INTRARI_IMPLICIT = 10000;
const VERSIUNE_MAX = 1000000000;
const HASH_RE = /^[0-9a-f]{64}$/;

function esteStringValid(v: unknown): v is string {
  return typeof v === "string" && v.length >= 1 && v.length <= 256 && v.trim().length > 0;
}

function esteVersiuneValida(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= 1 && v <= VERSIUNE_MAX;
}

function esteNumarTimpValid(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v >= 0;
}

function esteHashValid(v: unknown): v is string {
  return typeof v === "string" && HASH_RE.test(v);
}

function esteChitantaValida(v: unknown): v is string | null {
  return v === null || esteStringValid(v);
}

function cheieIntrare(factId: string, versiune: number, destinatar: string, suprafata: string): string {
  return JSON.stringify([factId, versiune, destinatar, suprafata]);
}

function comparaString(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function copiazaIntrare(i: IntrareShownTo): IntrareShownTo {
  return {
    factId: i.factId,
    versiune: i.versiune,
    destinatar: i.destinatar,
    suprafata: i.suprafata,
    hash: i.hash,
    chitantaId: i.chitantaId,
    primaAratareMs: i.primaAratareMs,
    ultimaAratareMs: i.ultimaAratareMs,
    numarAratari: i.numarAratari,
  };
}

function eroare<T>(cod: string, motiv: string): T {
  return { ok: false, cod, motiv } as unknown as T;
}

export class RegistruShownTo {
  private readonly maxIntrari: number;
  private readonly intrari: Map<string, IntrareShownTo>;
  private readonly cheiDupaFactVersiune: Map<string, string>;
  private ceasMs: number | null;

  constructor(opts?: { maxIntrari?: number }) {
    this.maxIntrari =
      opts && typeof opts.maxIntrari === "number" && Number.isInteger(opts.maxIntrari) && opts.maxIntrari >= 1
        ? opts.maxIntrari
        : MAX_INTRARI_IMPLICIT;
    this.intrari = new Map<string, IntrareShownTo>();
    this.cheiDupaFactVersiune = new Map<string, string>();
    this.ceasMs = null;
  }

  arata(input: {
    factId: string;
    versiune: number;
    destinatar: string;
    suprafata: string;
    hash: string;
    acumMs: number;
    chitantaId?: string | null;
  }): RezultatAratare {
    if (input === null || typeof input !== "object") {
      return eroare<RezultatAratare>("intrare-invalida", "Intrarea trebuie sa fie un obiect.");
    }

    if (!esteNumarTimpValid(input.acumMs)) {
      return eroare<RezultatAratare>("intrare-invalida", "Momentul acumMs trebuie sa fie un numar finit >= 0.");
    }

    if (this.ceasMs !== null && input.acumMs < this.ceasMs) {
      return eroare<RezultatAratare>("ceas-inapoi", "Ceasul nu poate merge inapoi fata de ultima valoare vazuta.");
    }

    if (
      !esteStringValid(input.factId) ||
      !esteVersiuneValida(input.versiune) ||
      !esteStringValid(input.destinatar) ||
      !esteStringValid(input.suprafata) ||
      !esteHashValid(input.hash)
    ) {
      return eroare<RezultatAratare>(
        "intrare-invalida",
        "Campurile factId, versiune, destinatar, suprafata sau hash nu sunt valide."
      );
    }

    let chitantaId: string | null;
    if (input.chitantaId === undefined || input.chitantaId === null) {
      chitantaId = null;
    } else if (esteStringValid(input.chitantaId)) {
      chitantaId = input.chitantaId;
    } else {
      return eroare<RezultatAratare>("intrare-invalida", "Identificatorul chitantei nu este valid.");
    }

    const cheieFactVersiune = JSON.stringify([input.factId, input.versiune]);
    const cheieExistentaPentruFapt = this.cheiDupaFactVersiune.get(cheieFactVersiune);
    if (cheieExistentaPentruFapt !== undefined) {
      const existentFapt = this.intrari.get(cheieExistentaPentruFapt);
      if (existentFapt !== undefined && existentFapt.hash !== input.hash) {
        return eroare<RezultatAratare>(
          "hash-conflict",
          "Exista deja o intrare pentru acest fact si versiune cu alt hash."
        );
      }
    }

    const cheie = cheieIntrare(input.factId, input.versiune, input.destinatar, input.suprafata);
    const existenta = this.intrari.get(cheie);

    if (existenta !== undefined) {
      if (existenta.chitantaId !== null && chitantaId !== null && existenta.chitantaId !== chitantaId) {
        return eroare<RezultatAratare>(
          "chitanta-conflict",
          "Intrarea existenta are un alt identificator de chitanta."
        );
      }

      if (existenta.chitantaId === null && chitantaId !== null) {
        existenta.chitantaId = chitantaId;
      }

      this.ceasMs = input.acumMs;

      if (input.acumMs === existenta.ultimaAratareMs) {
        return { ok: true, intrare: copiazaIntrare(existenta), dejaInregistrat: true };
      }

      existenta.numarAratari += 1;
      existenta.ultimaAratareMs = input.acumMs;
      return { ok: true, intrare: copiazaIntrare(existenta), dejaInregistrat: false };
    }

    if (this.intrari.size >= this.maxIntrari) {
      return eroare<RezultatAratare>("capacitate", "Capacitatea maxima a registrului a fost atinsa.");
    }

    const noua: IntrareShownTo = {
      factId: input.factId,
      versiune: input.versiune,
      destinatar: input.destinatar,
      suprafata: input.suprafata,
      hash: input.hash,
      chitantaId,
      primaAratareMs: input.acumMs,
      ultimaAratareMs: input.acumMs,
      numarAratari: 1,
    };

    this.intrari.set(cheie, noua);
    if (!this.cheiDupaFactVersiune.has(cheieFactVersiune)) {
      this.cheiDupaFactVersiune.set(cheieFactVersiune, cheie);
    }
    this.ceasMs = input.acumMs;

    return { ok: true, intrare: copiazaIntrare(noua), dejaInregistrat: false };
  }

  cineAVazut(factId: string, versiune?: number): RezultatCine {
    if (!esteStringValid(factId)) {
      return eroare<RezultatCine>("intrare-invalida", "FactId-ul nu este valid.");
    }
    if (versiune !== undefined && !esteVersiuneValida(versiune)) {
      return eroare<RezultatCine>("intrare-invalida", "Versiunea nu este valida.");
    }

    let cunoscut = false;
    const rezultate: IntrareShownTo[] = [];

    for (const intrare of this.intrari.values()) {
      if (intrare.factId !== factId) continue;
      cunoscut = true;
      if (versiune === undefined || intrare.versiune === versiune) {
        rezultate.push(copiazaIntrare(intrare));
      }
    }

    rezultate.sort((a, b) => {
      if (a.primaAratareMs !== b.primaAratareMs) return a.primaAratareMs - b.primaAratareMs;
      const cd = comparaString(a.destinatar, b.destinatar);
      if (cd !== 0) return cd;
      const cs = comparaString(a.suprafata, b.suprafata);
      if (cs !== 0) return cs;
      return a.versiune - b.versiune;
    });

    return { ok: true, cunoscut, intrari: rezultate };
  }

  aVazut(destinatar: string, factId: string): RezultatAVazut {
    if (!esteStringValid(destinatar) || !esteStringValid(factId)) {
      return eroare<RezultatAVazut>("intrare-invalida", "Destinatarul sau factId-ul nu este valid.");
    }

    let gasit = false;
    let versiuneMaxima: number | null = null;
    let ultimaAratareMs: number | null = null;
    let ultimaVersiune: number | null = null;
    let primaPentruUltima = -1;

    for (const intrare of this.intrari.values()) {
      if (intrare.destinatar !== destinatar || intrare.factId !== factId) continue;
      gasit = true;

      if (versiuneMaxima === null || intrare.versiune > versiuneMaxima) {
        versiuneMaxima = intrare.versiune;
      }

      if (ultimaAratareMs === null || intrare.ultimaAratareMs > ultimaAratareMs) {
        ultimaAratareMs = intrare.ultimaAratareMs;
        ultimaVersiune = intrare.versiune;
        primaPentruUltima = intrare.primaAratareMs;
      } else if (intrare.ultimaAratareMs === ultimaAratareMs) {
        if (
          intrare.primaAratareMs > primaPentruUltima ||
          (intrare.primaAratareMs === primaPentruUltima &&
            (ultimaVersiune === null || intrare.versiune > ultimaVersiune))
        ) {
          ultimaVersiune = intrare.versiune;
          primaPentruUltima = intrare.primaAratareMs;
        }
      }
    }

    if (!gasit) {
      return {
        ok: true,
        aVazut: false,
        versiuneMaxima: null,
        ultimaVersiune: null,
        ultimaAratareMs: null,
      };
    }

    return { ok: true, aVazut: true, versiuneMaxima, ultimaVersiune, ultimaAratareMs };
  }

  expusiLaVersiuneVeche(factId: string, versiuneCurenta: number): RezultatExpusi {
    if (!esteStringValid(factId)) {
      return eroare<RezultatExpusi>("intrare-invalida", "FactId-ul nu este valid.");
    }
    if (!esteVersiuneValida(versiuneCurenta)) {
      return eroare<RezultatExpusi>("intrare-invalida", "Versiunea curenta nu este valida.");
    }

    let cunoscut = false;
    const peDestinatar = new Map<string, { versiuneMaximaVazuta: number; ultimaAratareMs: number }>();

    for (const intrare of this.intrari.values()) {
      if (intrare.factId !== factId) continue;
      cunoscut = true;
      const actual = peDestinatar.get(intrare.destinatar);
      if (actual === undefined) {
        peDestinatar.set(intrare.destinatar, {
          versiuneMaximaVazuta: intrare.versiune,
          ultimaAratareMs: intrare.ultimaAratareMs,
        });
      } else {
        if (intrare.versiune > actual.versiuneMaximaVazuta) {
          actual.versiuneMaximaVazuta = intrare.versiune;
        }
        if (intrare.ultimaAratareMs > actual.ultimaAratareMs) {
          actual.ultimaAratareMs = intrare.ultimaAratareMs;
        }
      }
    }

    const expusi: { destinatar: string; versiuneMaximaVazuta: number; ultimaAratareMs: number }[] = [];
    for (const [destinatar, info] of peDestinatar) {
      if (info.versiuneMaximaVazuta < versiuneCurenta) {
        expusi.push({
          destinatar,
          versiuneMaximaVazuta: info.versiuneMaximaVazuta,
          ultimaAratareMs: info.ultimaAratareMs,
        });
      }
    }

    expusi.sort((a, b) => comparaString(a.destinatar, b.destinatar));

    return { ok: true, cunoscut, expusi };
  }

  snapshot(): string {
    const lista: IntrareShownTo[] = [];
    for (const intrare of this.intrari.values()) {
      lista.push(copiazaIntrare(intrare));
    }
    return JSON.stringify({
      versiune: 1,
      salvatLaMs: this.ceasMs,
      intrari: lista,
    });
  }

  static restaureaza(json: string, opts?: { maxIntrari?: number }): RezultatRestaurare {
    if (typeof json !== "string") {
      return eroare<RezultatRestaurare>("snapshot-invalid", "Snapshotul trebuie sa fie un sir JSON.");
    }

    let date: unknown;
    try {
      date = JSON.parse(json);
    } catch {
      return eroare<RezultatRestaurare>("snapshot-invalid", "Snapshotul nu este JSON valid.");
    }

    if (date === null || typeof date !== "object" || Array.isArray(date)) {
      return eroare<RezultatRestaurare>("snapshot-invalid", "Snapshotul nu are structura asteptata.");
    }

    const obj = date as Record<string, unknown>;

    if (obj.versiune !== 1) {
      return eroare<RezultatRestaurare>("snapshot-invalid", "Versiunea snapshotului nu este acceptata.");
    }

    if (!Array.isArray(obj.intrari)) {
      return eroare<RezultatRestaurare>("snapshot-invalid", "Lista de intrari lipseste sau nu este un array.");
    }

    let salvatLaMs: number | null;
    if (obj.salvatLaMs === null) {
      salvatLaMs = null;
    } else if (esteNumarTimpValid(obj.salvatLaMs)) {
      salvatLaMs = obj.salvatLaMs;
    } else {
      return eroare<RezultatRestaurare>("snapshot-invalid", "Valoarea salvatLaMs nu este valida.");
    }

    const vazute = new Set<string>();
    const hashPeFaptVersiune = new Map<string, string>();
    const intrari: IntrareShownTo[] = [];
    let maxUltimaAratareMs = -1;

    for (const element of obj.intrari as unknown[]) {
      if (element === null || typeof element !== "object" || Array.isArray(element)) {
        return eroare<RezultatRestaurare>("snapshot-invalid", "Una dintre intrari are structura invalida.");
      }
      const e = element as Record<string, unknown>;

      if (
        !esteStringValid(e.factId) ||
        !esteVersiuneValida(e.versiune) ||
        !esteStringValid(e.destinatar) ||
        !esteStringValid(e.suprafata) ||
        !esteHashValid(e.hash) ||
        !esteChitantaValida(e.chitantaId) ||
        !esteNumarTimpValid(e.primaAratareMs) ||
        !esteNumarTimpValid(e.ultimaAratareMs) ||
        typeof e.numarAratari !== "number" ||
        !Number.isInteger(e.numarAratari) ||
        e.numarAratari < 1
      ) {
        return eroare<RezultatRestaurare>("snapshot-invalid", "Una dintre intrari are campuri invalide.");
      }

      if (e.primaAratareMs > e.ultimaAratareMs) {
        return eroare<RezultatRestaurare>(
          "snapshot-invalid",
          "Prima aratare nu poate fi dupa ultima aratare."
        );
      }

      const cheie = cheieIntrare(e.factId, e.versiune, e.destinatar, e.suprafata);
      if (vazute.has(cheie)) {
        return eroare<RezultatRestaurare>("snapshot-invalid", "Cheie de intrare duplicata in snapshot.");
      }
      vazute.add(cheie);

      const cheieFV = JSON.stringify([e.factId, e.versiune]);
      const hashAnterior = hashPeFaptVersiune.get(cheieFV);
      if (hashAnterior !== undefined && hashAnterior !== e.hash) {
        return eroare<RezultatRestaurare>(
          "snapshot-invalid",
          "Conflict de hash intre intrarile snapshotului pentru acelasi fact si versiune."
        );
      }
      if (hashAnterior === undefined) {
        hashPeFaptVersiune.set(cheieFV, e.hash);
      }

      if (e.ultimaAratareMs > maxUltimaAratareMs) {
        maxUltimaAratareMs = e.ultimaAratareMs;
      }

      intrari.push({
        factId: e.factId,
        versiune: e.versiune,
        destinatar: e.destinatar,
        suprafata: e.suprafata,
        hash: e.hash,
        chitantaId: e.chitantaId as string | null,
        primaAratareMs: e.primaAratareMs,
        ultimaAratareMs: e.ultimaAratareMs,
        numarAratari: e.numarAratari,
      });
    }

    if (intrari.length > 0) {
      if (salvatLaMs === null) {
        return eroare<RezultatRestaurare>(
          "snapshot-invalid",
          "Un snapshot cu intrari trebuie sa aiba salvatLaMs."
        );
      }
      if (salvatLaMs < maxUltimaAratareMs) {
        return eroare<RezultatRestaurare>(
          "snapshot-invalid",
          "salvatLaMs este anterior ultimei aratari din snapshot."
        );
      }
    }

    if (
      opts &&
      typeof opts.maxIntrari === "number" &&
      Number.isInteger(opts.maxIntrari) &&
      opts.maxIntrari >= 1
    ) {
      if (intrari.length > opts.maxIntrari) {
        return eroare<RezultatRestaurare>("capacitate", "Numarul de intrari depaseste capacitatea ceruta.");
      }
    }

    const maxIntrari =
      opts && typeof opts.maxIntrari === "number" && Number.isInteger(opts.maxIntrari) && opts.maxIntrari >= 1
        ? opts.maxIntrari
        : Math.max(MAX_INTRARI_IMPLICIT, intrari.length);

    const registru = new RegistruShownTo({ maxIntrari });
    registru.ceasMs = salvatLaMs;

    for (const intrare of intrari) {
      const cheie = cheieIntrare(intrare.factId, intrare.versiune, intrare.destinatar, intrare.suprafata);
      registru.intrari.set(cheie, intrare);
      const cheieFV = JSON.stringify([intrare.factId, intrare.versiune]);
      if (!registru.cheiDupaFactVersiune.has(cheieFV)) {
        registru.cheiDupaFactVersiune.set(cheieFV, cheie);
      }
    }

    return { ok: true, registru };
  }
}
