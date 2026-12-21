// Contract pur pentru registrul de sesiuni concurente cu lease+fencing.
// Necablat în loop: cablarea în bucla aplicației cere gate separat.

export interface Lease { sessionId: string; owner: string; epoch: number; expiraLaMs: number }
export type RezultatLease = { ok: true; lease: Lease } | { ok: false; cod: string; motiv: string };
export type RezultatSimplu = { ok: true } | { ok: false; cod: string; motiv: string };
export type RezultatCitire = { ok: true; stare: unknown; epoch: number; owner: string | null; expiraLaMs: number; activ: boolean } | { ok: false; cod: string; motiv: string };
export type RezultatRestaurare = { ok: true; registru: RegistruSesiuni; expirate: string[] } | { ok: false; cod: string; motiv: string };

interface Intrare {
  sessionId: string;
  owner: string | null;
  epoch: number;
  expiraLaMs: number;
  stare: unknown;
}

const TTL_MAX_MS = 86400000;
const MAX_IMPLICIT = 64;

type RezultatValidareStare = { ok: true; valoare: unknown } | { ok: false };

function esteObiectSimplu(v: unknown): v is Record<string, unknown> {
  if (typeof v !== "object" || v === null) return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

function copiazaStareJson(valoare: unknown, stiva: unknown[]): RezultatValidareStare {
  if (valoare === null) return { ok: true, valoare: null };
  const tip = typeof valoare;
  if (tip === "boolean" || tip === "string") return { ok: true, valoare };
  if (tip === "number") {
    if (!Number.isFinite(valoare as number)) return { ok: false };
    return { ok: true, valoare: valoare as number };
  }
  if (tip !== "object") return { ok: false };
  if (stiva.indexOf(valoare) !== -1) return { ok: false };
  stiva.push(valoare);
  try {
    if (Array.isArray(valoare)) {
      const rezultat: unknown[] = [];
      for (let i = 0; i < valoare.length; i++) {
        const elem = valoare[i];
        const copie = copiazaStareJson(elem, stiva);
        if (!copie.ok) return { ok: false };
        rezultat.push(copie.valoare);
      }
      return { ok: true, valoare: rezultat };
    }
    if (!esteObiectSimplu(valoare)) return { ok: false };
    const sursa = valoare as Record<string, unknown>;
    const chei = Object.keys(sursa);
    const copie: Record<string, unknown> = {};
    for (let i = 0; i < chei.length; i++) {
      const cheie = chei[i];
      const sub = copiazaStareJson(sursa[cheie], stiva);
      if (!sub.ok) return { ok: false };
      copie[cheie] = sub.valoare;
    }
    return { ok: true, valoare: copie };
  } finally {
    stiva.pop();
  }
}

function valideazaSiCopiazaStare(valoare: unknown): RezultatValidareStare {
  return copiazaStareJson(valoare, []);
}

function textValid(v: unknown): boolean {
  return typeof v === "string" && v.trim().length > 0;
}

function ttlValid(ttlMs: unknown): boolean {
  return typeof ttlMs === "number" && Number.isFinite(ttlMs) && ttlMs > 0 && ttlMs <= TTL_MAX_MS;
}

function epochValid(v: unknown): boolean {
  return typeof v === "number" && Number.isInteger(v) && v >= 1;
}

function motiv(cod: string): string {
  switch (cod) {
    case "ceas-inapoi": return "ceasul injectat a mers înapoi sau nu este finit";
    case "ceas-invalid": return "acumMs trebuie să fie un număr finit";
    case "intrare-invalida": return "sessionId sau owner invalid";
    case "ttl-nepermis": return "ttlMs trebuie să fie finit, pozitiv și cel mult 86400000";
    case "ocupata": return "sesiunea are deja un lease activ al altui owner";
    case "capacitate": return "numărul maxim de sesiuni a fost atins";
    case "inexistenta": return "sesiunea nu există";
    case "fencing": return "owner sau epoch nu corespund lease-ului curent";
    case "lease-expirat": return "lease-ul a expirat";
    case "stare-invalida": return "starea nu este o valoare JSON pură";
    case "snapshot-invalid": return "snapshotul nu are forma așteptată";
    default: return "eroare necunoscută";
  }
}

function eroare(cod: string): { ok: false; cod: string; motiv: string } {
  return { ok: false, cod, motiv: motiv(cod) };
}

function copieLease(intrare: Intrare): Lease {
  return {
    sessionId: intrare.sessionId,
    owner: intrare.owner as string,
    epoch: intrare.epoch,
    expiraLaMs: intrare.expiraLaMs
  };
}

export class RegistruSesiuni {
  private readonly maxSesiuni: number;
  private readonly sesiuni: Map<string, Intrare>;
  private ultimaMs: number;

  constructor(opts?: { maxSesiuni?: number }) {
    let max = MAX_IMPLICIT;
    if (opts && typeof opts.maxSesiuni === "number" && Number.isInteger(opts.maxSesiuni) && opts.maxSesiuni >= 1) {
      max = opts.maxSesiuni;
    }
    this.maxSesiuni = max;
    this.sesiuni = new Map<string, Intrare>();
    this.ultimaMs = -Infinity;
  }

  private avanseazaCeas(acumMs: number): boolean {
    if (typeof acumMs !== "number" || !Number.isFinite(acumMs)) return false;
    if (acumMs < this.ultimaMs) return false;
    this.ultimaMs = acumMs;
    return true;
  }

  private leaseActiv(intrare: Intrare, acumMs: number): boolean {
    return intrare.owner !== null && acumMs < intrare.expiraLaMs;
  }

  deschide(sessionId: string, owner: string, acumMs: number, ttlMs: number): RezultatLease {
    if (!textValid(sessionId) || !textValid(owner)) return eroare("intrare-invalida");
    if (!ttlValid(ttlMs)) return eroare("ttl-nepermis");
    if (!this.avanseazaCeas(acumMs)) return eroare("ceas-inapoi");
    const existenta = this.sesiuni.get(sessionId);
    if (existenta === undefined) {
      if (this.sesiuni.size >= this.maxSesiuni) return eroare("capacitate");
      const noua: Intrare = {
        sessionId,
        owner,
        epoch: 1,
        expiraLaMs: acumMs + ttlMs,
        stare: null
      };
      this.sesiuni.set(sessionId, noua);
      return { ok: true, lease: copieLease(noua) };
    }
    if (this.leaseActiv(existenta, acumMs)) {
      if (existenta.owner === owner) {
        return { ok: true, lease: copieLease(existenta) };
      }
      return eroare("ocupata");
    }
    existenta.epoch = existenta.epoch + 1;
    existenta.owner = owner;
    existenta.expiraLaMs = acumMs + ttlMs;
    return { ok: true, lease: copieLease(existenta) };
  }

  scrie(sessionId: string, owner: string, epoch: number, stare: unknown, acumMs: number): RezultatSimplu {
    if (!textValid(sessionId) || !textValid(owner)) return eroare("intrare-invalida");
    const copie = valideazaSiCopiazaStare(stare);
    if (!copie.ok) return eroare("stare-invalida");
    if (!this.avanseazaCeas(acumMs)) return eroare("ceas-inapoi");
    const intrare = this.sesiuni.get(sessionId);
    if (intrare === undefined) return eroare("inexistenta");
    if (intrare.owner === null || intrare.owner !== owner || intrare.epoch !== epoch) return eroare("fencing");
    if (acumMs >= intrare.expiraLaMs) return eroare("lease-expirat");
    intrare.stare = copie.valoare;
    return { ok: true };
  }

  citeste(sessionId: string): RezultatCitire {
    const intrare = this.sesiuni.get(sessionId);
    if (intrare === undefined) return eroare("inexistenta");
    const copie = copiazaStareJson(intrare.stare, []);
    const stare = copie.ok ? copie.valoare : null;
    const activ = intrare.owner !== null && this.ultimaMs < intrare.expiraLaMs;
    return {
      ok: true,
      stare,
      epoch: intrare.epoch,
      owner: intrare.owner,
      expiraLaMs: intrare.expiraLaMs,
      activ
    };
  }

  reinnoieste(sessionId: string, owner: string, epoch: number, acumMs: number, ttlMs: number): RezultatLease {
    if (!textValid(sessionId) || !textValid(owner)) return eroare("intrare-invalida");
    if (!ttlValid(ttlMs)) return eroare("ttl-nepermis");
    if (!this.avanseazaCeas(acumMs)) return eroare("ceas-inapoi");
    const intrare = this.sesiuni.get(sessionId);
    if (intrare === undefined) return eroare("inexistenta");
    if (intrare.owner === null || intrare.owner !== owner || intrare.epoch !== epoch) return eroare("fencing");
    if (acumMs >= intrare.expiraLaMs) return eroare("lease-expirat");
    intrare.expiraLaMs = acumMs + ttlMs;
    return { ok: true, lease: copieLease(intrare) };
  }

  elibereaza(sessionId: string, owner: string, epoch: number, acumMs: number): RezultatSimplu {
    if (!textValid(sessionId) || !textValid(owner)) return eroare("intrare-invalida");
    if (!this.avanseazaCeas(acumMs)) return eroare("ceas-inapoi");
    const intrare = this.sesiuni.get(sessionId);
    if (intrare === undefined) return eroare("inexistenta");
    if (intrare.owner === null || intrare.owner !== owner || intrare.epoch !== epoch) return eroare("fencing");
    intrare.owner = null;
    return { ok: true };
  }

  snapshot(acumMs: number): string {
    let salvatLaMs: number;
    if (typeof acumMs !== "number" || !Number.isFinite(acumMs) || acumMs < this.ultimaMs) {
      salvatLaMs = Number.isFinite(this.ultimaMs) ? this.ultimaMs : 0;
    } else {
      this.ultimaMs = acumMs;
      salvatLaMs = acumMs;
    }
    const sesiuni: unknown[] = [];
    this.sesiuni.forEach((intrare) => {
      const copie = copiazaStareJson(intrare.stare, []);
      sesiuni.push({
        sessionId: intrare.sessionId,
        owner: intrare.owner,
        epoch: intrare.epoch,
        expiraLaMs: intrare.expiraLaMs,
        stare: copie.ok ? copie.valoare : null
      });
    });
    return JSON.stringify({ versiune: 1, salvatLaMs, sesiuni });
  }

  static restaureaza(json: string, acumMs: number): RezultatRestaurare {
    let brut: unknown;
    try {
      brut = JSON.parse(json);
    } catch {
      return eroare("snapshot-invalid");
    }
    if (typeof brut !== "object" || brut === null || Array.isArray(brut)) return eroare("snapshot-invalid");
    const obj = brut as Record<string, unknown>;
    if (obj.versiune !== 1) return eroare("snapshot-invalid");
    if (typeof obj.salvatLaMs !== "number" || !Number.isFinite(obj.salvatLaMs)) return eroare("snapshot-invalid");
    if (!Array.isArray(obj.sesiuni)) return eroare("snapshot-invalid");
    const intrari: Intrare[] = [];
    const vazute = new Set<string>();
    for (let i = 0; i < obj.sesiuni.length; i++) {
      const element = obj.sesiuni[i];
      if (typeof element !== "object" || element === null || Array.isArray(element)) return eroare("snapshot-invalid");
      const s = element as Record<string, unknown>;
      if (!textValid(s.sessionId)) return eroare("snapshot-invalid");
      if (!(s.owner === null || typeof s.owner === "string")) return eroare("snapshot-invalid");
      if (typeof s.owner === "string" && s.owner.length === 0) return eroare("snapshot-invalid");
      if (!epochValid(s.epoch)) return eroare("snapshot-invalid");
      if (typeof s.expiraLaMs !== "number" || !Number.isFinite(s.expiraLaMs)) return eroare("snapshot-invalid");
      const copie = valideazaSiCopiazaStare(s.stare);
      if (!copie.ok) return eroare("snapshot-invalid");
      const sessionId = s.sessionId as string;
      if (vazute.has(sessionId)) return eroare("snapshot-invalid");
      vazute.add(sessionId);
      intrari.push({
        sessionId,
        owner: s.owner as string | null,
        epoch: s.epoch as number,
        expiraLaMs: s.expiraLaMs as number,
        stare: copie.valoare
      });
    }
    if (typeof acumMs !== "number" || !Number.isFinite(acumMs)) return eroare("ceas-invalid");
    // Ceas înapoi față de salvare: clamp la salvatLaMs (lease expirat la salvare nu renaste).
    const acumEfectiv = acumMs < obj.salvatLaMs ? obj.salvatLaMs : acumMs;
    const max = Math.max(MAX_IMPLICIT, intrari.length);
    const registru = new RegistruSesiuni({ maxSesiuni: max });
    registru.ultimaMs = acumEfectiv;
    const expirate: string[] = [];
    for (let i = 0; i < intrari.length; i++) {
      const intrare = intrari[i];
      if (intrare.owner !== null && intrare.expiraLaMs <= acumEfectiv) {
        expirate.push(intrare.sessionId);
        intrare.owner = null;
      }
      registru.sesiuni.set(intrare.sessionId, intrare);
    }
    return { ok: true, registru, expirate };
  }
}
