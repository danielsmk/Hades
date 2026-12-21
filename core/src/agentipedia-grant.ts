// Antet: Mock pur pentru contractul grant Agentipedia/Agentiverse.
// NU e dovadă de securitate de transport; CSRF/bind real la granița HTTP.
import { creeazaGrant, folosesteGrant, stareGrant } from "./expiring-grant.ts";
import type { Grant } from "./expiring-grant.ts";

export const SCOPE_PERMISE = [
  "agentipedia:read-only",
  "agentipedia:read-only:recall",
  "agentipedia:read-only:search",
] as const;

export interface CerereEmitere {
  principal: string;
  scope: readonly string[];
  ttlMs: number;
  maxFolosiri: number;
  acumMs: number;
  csrfToken: string;
  csrfAsteptat: string;
}

export type RezultatEmitere =
  | { emis: true; grant: Grant; cod: string; motiv: string }
  | { emis: false; cod: string; motiv: string };

export interface RezultatAcces {
  permis: boolean;
  cod: string;
  motiv: string;
  grant: Grant;
  folosiriRamase: number;
}

export interface RezultatBind {
  permis: boolean;
  cod: string;
  motiv: string;
}

const TTL_MAXIM_MS = 3600000;
const FOLOSIRI_MAXIME = 50;
const ALLOWLIST_SCOPE: readonly string[] = SCOPE_PERMISE;

function csrfEgalConstantTime(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  if (a.length === 0) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function scopeInAllowlistExact(scope: string): boolean {
  for (let i = 0; i < ALLOWLIST_SCOPE.length; i++) {
    if (ALLOWLIST_SCOPE[i] === scope) return true;
  }
  return false;
}

function scopeGolSauDuplicat(scope: readonly string[]): boolean {
  if (!Array.isArray(scope) || scope.length === 0) return true;
  const vazute = new Set<string>();
  for (let i = 0; i < scope.length; i++) {
    const s = scope[i];
    if (typeof s !== "string") return true;
    if (vazute.has(s)) return true;
    vazute.add(s);
  }
  return false;
}

function scopeMalformat(scope: unknown): string | null {
  if (!Array.isArray(scope)) return "Scope-ul grantului nu este un array.";
  if (scope.length === 0) return "Scope-ul grantului este gol.";
  for (let i = 0; i < scope.length; i++) {
    const s = scope[i];
    if (typeof s !== "string" || s.length === 0) {
      return "Scope-ul grantului conține un element care nu este string sau este gol.";
    }
  }
  return null;
}

function scopeAreElementInAfaraAllowlist(scope: readonly string[]): boolean {
  for (let i = 0; i < scope.length; i++) {
    if (!scopeInAllowlistExact(scope[i])) return true;
  }
  return false;
}

export function emiteGrantAgentipedia(c: CerereEmitere): RezultatEmitere {
  if (typeof c.principal !== "string" || c.principal.trim() === "") {
    return {
      emis: false,
      cod: "principal-lipsa",
      motiv: "Principalul lipsește sau este gol după trim.",
    };
  }

  if (
    typeof c.csrfToken !== "string" ||
    typeof c.csrfAsteptat !== "string" ||
    c.csrfToken.length === 0 ||
    c.csrfAsteptat.length === 0 ||
    !csrfEgalConstantTime(c.csrfToken, c.csrfAsteptat)
  ) {
    return {
      emis: false,
      cod: "csrf-invalid",
      motiv: "Tokenul CSRF lipsește sau nu corespunde.",
    };
  }

  if (scopeGolSauDuplicat(c.scope)) {
    return {
      emis: false,
      cod: "scope-nepermis",
      motiv: "Scope-ul este gol sau conține duplicate.",
    };
  }

  if (scopeAreElementInAfaraAllowlist(c.scope)) {
    return {
      emis: false,
      cod: "scope-nepermis",
      motiv: "Scope-ul conține un element în afara allowlist-ului.",
    };
  }

  if (
    typeof c.ttlMs !== "number" ||
    !Number.isFinite(c.ttlMs) ||
    c.ttlMs <= 0 ||
    c.ttlMs > TTL_MAXIM_MS
  ) {
    return {
      emis: false,
      cod: "ttl-nepermis",
      motiv: "TTL-ul este invalid sau depășește limita maximă.",
    };
  }

  if (
    typeof c.maxFolosiri !== "number" ||
    !Number.isInteger(c.maxFolosiri) ||
    c.maxFolosiri < 1 ||
    c.maxFolosiri > FOLOSIRI_MAXIME
  ) {
    return {
      emis: false,
      cod: "folosiri-nepermise",
      motiv: "Numărul maxim de folosiri este invalid.",
    };
  }

  if (typeof c.acumMs !== "number" || !Number.isFinite(c.acumMs)) {
    return {
      emis: false,
      cod: "timp-nevalid",
      motiv: "Timpul curent nu este valid.",
    };
  }

  const rezultat = creeazaGrant({
    id: `agentipedia:${c.principal}`,
    scope: c.scope,
    ttlMs: c.ttlMs,
    maxFolosiri: c.maxFolosiri,
    acumMs: c.acumMs,
    ttlMaximMs: TTL_MAXIM_MS,
  });

  if (!rezultat.creat) {
    return {
      emis: false,
      cod: "emitere-refuzata",
      motiv: rezultat.motiv,
    };
  }

  return {
    emis: true,
    grant: rezultat.grant,
    cod: "emis",
    motiv: "Grantul a fost emis.",
  };
}

export function autorizeazaAcces(
  grant: Grant,
  scopeCerut: string,
  acumMs: number
): RezultatAcces {
  const folosiriRamaseInainte = grant.folosiriRamase;

  if (typeof acumMs !== "number" || !Number.isFinite(acumMs)) {
    return {
      permis: false,
      cod: "timp-nevalid",
      motiv: "Timpul curent nu este valid.",
      grant,
      folosiriRamase: folosiriRamaseInainte,
    };
  }

  if (typeof scopeCerut !== "string" || !scopeInAllowlistExact(scopeCerut)) {
    return {
      permis: false,
      cod: "scope-nepermis",
      motiv: "Scope-ul cerut este în afara allowlist-ului.",
      grant,
      folosiriRamase: folosiriRamaseInainte,
    };
  }

  const motivMalformat = scopeMalformat((grant as { scope?: unknown } | null | undefined)?.scope);
  if (motivMalformat !== null) {
    return {
      permis: false,
      cod: "grant-malformat",
      motiv: motivMalformat,
      grant,
      folosiriRamase: folosiriRamaseInainte,
    };
  }

  const stare = stareGrant(grant, acumMs);
  if (stare.stare !== "activ") {
    return {
      permis: false,
      cod: "grant-inactiv",
      motiv: `Grantul nu este activ (stare: ${stare.stare}).`,
      grant,
      folosiriRamase: folosiriRamaseInainte,
    };
  }

  const rezultat = folosesteGrant(grant, scopeCerut, acumMs);

  if (!rezultat.permis) {
    return {
      permis: false,
      cod: "scope-in-afara-grantului",
      motiv: rezultat.motiv,
      grant,
      folosiriRamase: rezultat.folosiriRamase,
    };
  }

  return {
    permis: true,
    cod: "permis",
    motiv: "Accesul a fost permis și o folosire a fost consumată.",
    grant: rezultat.grant,
    folosiriRamase: rezultat.folosiriRamase,
  };
}

export function verificaBind(c: { host?: string }): RezultatBind {
  if (
    c === undefined ||
    c === null ||
    c.host === undefined ||
    c.host === "127.0.0.1" ||
    c.host === "::1"
  ) {
    return {
      permis: true,
      cod: "permis",
      motiv: "Bind-ul local este permis.",
    };
  }

  return {
    permis: false,
    cod: "bind-nepermis",
    motiv: "Bind-ul nu corespunde unui host local permis.",
  };
}
