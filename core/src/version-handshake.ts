// Handshake de versiune aplicație ↔ core. Semver simplu, strict (x.y.z).
// Necunoscut sau invalid = blocat cinstit, aprobările rămân închise.

export interface VersiuneParte {
  versiune?: string;
  protocol?: number;
}

export interface VersiuneCore extends VersiuneParte {
  /** Intervalul de protocol acceptat; lipsă = doar protocolul exact al core-ului. */
  protocolMinim?: number;
  protocolMaxim?: number;
  /** Versiunea minimă de aplicație acceptată de core. */
  versiuneMinimaAplicatie?: string;
}

export type VerdictHandshake = "compatibil" | "actualizare-necesara" | "blocat";

export interface RezultatHandshake {
  verdict: VerdictHandshake;
  eticheta: string;
  /** Doar „compatibil" deschide aprobările. */
  aprobariPermise: boolean;
  /** Cine trebuie actualizat, când verdictul o cere. */
  tintaActualizare?: "aplicatie" | "core";
  motiv: string;
}

export interface Semver { major: number; minor: number; patch: number }

/** Strict: doar „x.y.z", fără prefix v, fără zerouri în față, fără sufixe. */
export function parseazaSemver(text: unknown): Semver | undefined {
  if (typeof text !== "string") return undefined;
  const m = text.match(/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/);
  if (!m) return undefined;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]) };
}

export function comparaSemver(a: Semver, b: Semver): number {
  return a.major - b.major || a.minor - b.minor || a.patch - b.patch;
}

function protocolValid(p: unknown): p is number {
  // 0 e rezervat = invalid (niciodată acceptat, aprobările rămân închise).
  return typeof p === "number" && Number.isInteger(p) && p >= 1;
}

function blocat(motiv: string): RezultatHandshake {
  return {
    verdict: "blocat", eticheta: "Blocat — aprobări închise",
    aprobariPermise: false, motiv,
  };
}

function actualizare(tinta: "aplicatie" | "core", motiv: string): RezultatHandshake {
  return {
    verdict: "actualizare-necesara",
    eticheta: tinta === "aplicatie"
      ? "Actualizare necesară: aplicația" : "Actualizare necesară: core-ul",
    aprobariPermise: false, tintaActualizare: tinta, motiv,
  };
}

export function handshakeVersiune(
  aplicatie: VersiuneParte, core: VersiuneCore,
): RezultatHandshake {
  const vApp = parseazaSemver(aplicatie?.versiune);
  const vCore = parseazaSemver(core?.versiune);
  if (!vApp) return blocat("Versiunea aplicației e necunoscută sau invalidă");
  if (!vCore) return blocat("Versiunea core-ului e necunoscută sau invalidă");
  if (!protocolValid(aplicatie.protocol))
    return blocat("Protocolul aplicației e necunoscut sau invalid");
  if (!protocolValid(core.protocol))
    return blocat("Protocolul core-ului e necunoscut sau invalid");

  const minim = core.protocolMinim ?? core.protocol;
  const maxim = core.protocolMaxim ?? core.protocol;
  if (!protocolValid(minim) || !protocolValid(maxim) || minim > maxim)
    return blocat("Intervalul de protocol declarat de core e invalid");
  if (core.protocol < minim || core.protocol > maxim)
    return blocat("Protocolul core-ului e în afara intervalului declarat de el");

  if (aplicatie.protocol < minim)
    return actualizare("aplicatie",
      `Protocolul aplicației (${aplicatie.protocol}) e sub minimul acceptat (${minim})`);
  if (aplicatie.protocol > maxim)
    return actualizare("core",
      `Protocolul aplicației (${aplicatie.protocol}) e peste maximul acceptat (${maxim})`);

  if (core.versiuneMinimaAplicatie !== undefined) {
    const vMin = parseazaSemver(core.versiuneMinimaAplicatie);
    if (!vMin) return blocat("Versiunea minimă de aplicație declarată de core e invalidă");
    if (comparaSemver(vApp, vMin) < 0)
      return actualizare("aplicatie",
        `Aplicația ${aplicatie.versiune} e sub minimul cerut ${core.versiuneMinimaAplicatie}`);
  }

  return {
    verdict: "compatibil", eticheta: "Compatibil", aprobariPermise: true,
    motiv: `Aplicație ${aplicatie.versiune} (protocol ${aplicatie.protocol}) ` +
      `cu core ${core.versiune} (protocol ${core.protocol})`,
  };
}
