// Grant îngust: scope exact/sub-scope + TTL + număr maxim de folosiri.
// Timpul e injectat (acumMs). Orice folosire peste scope/expirată/revocată
// = refuz și NU consumă o folosire. Starea e imuabilă: funcțiile întorc
// un grant nou, originalul rămâne neatins.

export interface Grant {
  id: string;
  /** Scope-uri înguste, ex. „fisiere:citire:/proiect". Fără wildcard. */
  scope: readonly string[];
  creatLaMs: number;
  expiraLaMs: number;
  maxFolosiri: number;
  folosiriRamase: number;
  revocat: boolean;
}

export interface CerereGrant {
  id: string;
  scope: readonly string[];
  ttlMs: number;
  maxFolosiri: number;
  acumMs: number;
  /** Plafon TTL, implicit 1 oră; peste plafon cererea e respinsă. */
  ttlMaximMs?: number;
}

export type RezultatCreare =
  | { creat: true; eticheta: string; grant: Grant }
  | { creat: false; eticheta: string; motiv: string };

export interface RezultatFolosire {
  permis: boolean;
  eticheta: string;
  motiv: string;
  grant: Grant;
  msRamase: number;
  folosiriRamase: number;
}

export type StareGrant = "activ" | "expirat" | "revocat" | "epuizat";

export interface StareGrantDetaliata {
  stare: StareGrant;
  eticheta: string;
  msRamase: number;
  folosiriRamase: number;
  countdown: string;
}

const TTL_MAXIM_IMPLICIT = 3_600_000; // 1 oră

function scopeValid(s: unknown): s is string {
  return typeof s === "string" && s.trim().length > 0 &&
    !s.includes("*") && !/\s/.test(s);
}

/** Acordat „a:b" permite „a:b" și sub-scope-ul mai îngust „a:b:c", nimic altceva. */
export function scopePermis(acordat: readonly string[], cerut: string): boolean {
  if (!scopeValid(cerut)) return false;
  // Refuză segmente de navigare "."/".." și slash dublu "/" (fail-closed).
  if (cerut.split(/[:/]/).some((seg) => seg === "." || seg === "..")) return false;
  if (cerut.includes("//")) return false;
  return acordat.some((s) =>
    cerut === s || cerut.startsWith(s + ":") || cerut.startsWith(s + "/"));
}

export function creeazaGrant(cerere: CerereGrant): RezultatCreare {
  const respins = (motiv: string): RezultatCreare =>
    ({ creat: false, eticheta: "Grant respins", motiv });
  if (!cerere.id?.trim()) return respins("Grantul are nevoie de un id");
  if (!Array.isArray(cerere.scope) || cerere.scope.length === 0)
    return respins("Grantul are nevoie de cel puțin un scope îngust");
  if (!cerere.scope.every(scopeValid))
    return respins("Scope invalid sau prea larg (fără wildcard, fără spații)");
  if (!Number.isFinite(cerere.acumMs)) return respins("Timpul curent e necunoscut");
  const plafon = cerere.ttlMaximMs ?? TTL_MAXIM_IMPLICIT;
  // Plafonul cerut explicit trebuie să fie finit și pozitiv.
  if (cerere.ttlMaximMs !== undefined &&
    (!Number.isFinite(cerere.ttlMaximMs) || cerere.ttlMaximMs <= 0))
    return respins(`Plafonul TTL (ttlMaximMs=${cerere.ttlMaximMs}) trebuie să fie finit și pozitiv`);
  if (!Number.isFinite(cerere.ttlMs) || cerere.ttlMs <= 0)
    return respins("TTL-ul trebuie să fie pozitiv");
  if (cerere.ttlMs > plafon)
    return respins(`TTL-ul depășește plafonul de ${plafon} ms`);
  if (!Number.isInteger(cerere.maxFolosiri) || cerere.maxFolosiri < 1)
    return respins("Numărul maxim de folosiri trebuie să fie întreg ≥ 1");
  return {
    creat: true, eticheta: "Grant activ",
    grant: {
      id: cerere.id, scope: [...cerere.scope], creatLaMs: cerere.acumMs,
      expiraLaMs: cerere.acumMs + cerere.ttlMs,
      maxFolosiri: cerere.maxFolosiri, folosiriRamase: cerere.maxFolosiri,
      revocat: false,
    },
  };
}

export function formateazaCountdown(msRamase: number): string {
  if (!Number.isFinite(msRamase) || msRamase <= 0) return "expirat";
  const secunde = Math.ceil(msRamase / 1000);
  if (secunde < 60) return `expiră în ${secunde} s`;
  const minute = Math.floor(secunde / 60);
  const restSecunde = secunde % 60;
  if (minute < 60)
    return restSecunde ? `expiră în ${minute} min ${restSecunde} s`
      : `expiră în ${minute} min`;
  const ore = Math.floor(minute / 60);
  const restMinute = minute % 60;
  return restMinute ? `expiră în ${ore} h ${restMinute} min` : `expiră în ${ore} h`;
}

export function stareGrant(grant: Grant, acumMs: number): StareGrantDetaliata {
  const msRamase = Number.isFinite(acumMs) && Number.isFinite(grant.expiraLaMs)
    ? Math.max(0, grant.expiraLaMs - acumMs) : 0;
  const stare: StareGrant = grant.revocat ? "revocat"
    : (!Number.isFinite(grant.expiraLaMs) || msRamase <= 0) ? "expirat"
    : grant.folosiriRamase <= 0 ? "epuizat" : "activ";
  const eticheta = { activ: "Grant activ", expirat: "Grant expirat",
    revocat: "Grant revocat", epuizat: "Grant epuizat" }[stare];
  return {
    stare, eticheta, msRamase, folosiriRamase: grant.folosiriRamase,
    countdown: stare === "activ" ? formateazaCountdown(msRamase) : eticheta.toLowerCase(),
  };
}

export function folosesteGrant(
  grant: Grant, scopeCerut: string, acumMs: number,
): RezultatFolosire {
  const stare = stareGrant(grant, acumMs);
  const refuz = (motiv: string): RezultatFolosire => ({
    permis: false, eticheta: "Folosire refuzată", motiv, grant,
    msRamase: stare.msRamase, folosiriRamase: grant.folosiriRamase,
  });
  if (!Number.isFinite(acumMs)) return refuz("Timpul curent e necunoscut");
  if (stare.stare !== "activ") return refuz(`Grantul nu mai e activ: ${stare.stare}`);
  if (!scopePermis(grant.scope, scopeCerut))
    return refuz(`Scope-ul cerut („${scopeCerut}”) e în afara grantului`);
  const nou: Grant = { ...grant, folosiriRamase: grant.folosiriRamase - 1 };
  return {
    permis: true, eticheta: "Folosire permisă",
    motiv: `Scope permis; mai rămân ${nou.folosiriRamase} folosiri`,
    grant: nou, msRamase: stare.msRamase, folosiriRamase: nou.folosiriRamase,
  };
}

export function revocaGrant(grant: Grant): Grant {
  return { ...grant, revocat: true };
}
