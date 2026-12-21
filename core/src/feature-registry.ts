// Registrul feature-urilor integrate ca module pure (loturi 2026-12-21).
// Stare cinstită: modul + teste în core; cablarea în fluxuri/UI/persistență
// e felie separată per feature, nu se pretinde aici.
export interface FeatureIntegrata {
  id: string;
  titlu: string;
  modul: string;
  cablare: "modul" | "flux" | "ui";
}

export const FEATURES: readonly FeatureIntegrata[] = [
  { id: "egress-ledger", titlu: "Jurnal de ieșire", modul: "egress-ledger.ts", cablare: "modul" },
  { id: "loop-detector", titlu: "Detector de buclă", modul: "loop-detector.ts", cablare: "modul" },
  { id: "compaction-receipt", titlu: "Compresie cu chitanță", modul: "compaction-receipt.ts", cablare: "modul" },
  { id: "number-grounding", titlu: "Fiecare cifră cu sursă", modul: "number-grounding.ts", cablare: "modul" },
  { id: "scope-proof", titlu: "Dovada de neatingere", modul: "scope-proof.ts", cablare: "modul" },
  { id: "error-humanizer", titlu: "Eroarea tradusă în omenește", modul: "error-humanizer.ts", cablare: "modul" },
  { id: "link-check", titlu: "Niciun link mort", modul: "link-check.ts", cablare: "modul" },
  { id: "version-handshake", titlu: "Handshake de versiune", modul: "version-handshake.ts", cablare: "modul" },
  { id: "expiring-grant", titlu: "Permisiune cu expirare", modul: "expiring-grant.ts", cablare: "modul" },
  { id: "decision-queue", titlu: "O singură întrebare o dată", modul: "decision-queue.ts", cablare: "modul" },
  { id: "crash-blackbox", titlu: "Cutia neagră a app-ului", modul: "crash-blackbox.ts", cablare: "modul" },
  { id: "vram-arbiter", titlu: "Arbitru VRAM", modul: "vram-arbiter.ts", cablare: "modul" },
  { id: "canary", titlu: "Canary înainte de promovare", modul: "canary.ts", cablare: "modul" },
  { id: "agent-trust", titlu: "Registru de încredere per agent", modul: "agent-trust.ts", cablare: "modul" },
  { id: "forget-proof", titlu: "Uită, dovedit", modul: "forget-proof.ts", cablare: "modul" },
  { id: "changelog", titlu: "Changelog din patch-uri", modul: "changelog.ts", cablare: "modul" },
  { id: "command-lint", titlu: "Comanda verificată înainte de lipire", modul: "command-lint.ts", cablare: "modul" },
  { id: "quarantine-scanner", titlu: "Carantină anti-injection", modul: "quarantine-scanner.ts", cablare: "modul" },
  { id: "hands-rehearsal", titlu: "Mâini în repetiție", modul: "hands-rehearsal.ts", cablare: "modul" },
  { id: "self-heal", titlu: "Auto-vindecare o încercare", modul: "self-heal.ts", cablare: "modul" },
  { id: "twin-test", titlu: "Testul de geamăn", modul: "twin-test.ts", cablare: "modul" },
  { id: "pocket-memory", titlu: "Memoria de buzunar", modul: "pocket-memory.ts", cablare: "modul" },
  { id: "bionic-reading", titlu: "Citire bionică", modul: "bionic-reading.ts", cablare: "modul" },
  { id: "clipboard-bridge", titlu: "Clipboard cu expirare", modul: "clipboard-bridge.ts", cablare: "modul" },
  { id: "private-mode", titlu: "Îngheață învățarea", modul: "private-mode.ts", cablare: "modul" },
  { id: "driving-mode", titlu: "Mod Condus", modul: "driving-mode.ts", cablare: "modul" },
  { id: "redaction-shield", titlu: "Scut de redactare", modul: "redaction-shield.ts", cablare: "modul" },
  { id: "shift-parse", titlu: "Program de ture din text OCR", modul: "shift-parse.ts", cablare: "modul" },
  { id: "glove-mode", titlu: "Mod mănuși ude", modul: "glove-mode.ts", cablare: "modul" },
  { id: "paste-guard", titlu: "Gardă la lipire", modul: "paste-guard.ts", cablare: "modul" },
  { id: "premortem", titlu: "Pre-mortem 30 de secunde", modul: "premortem.ts", cablare: "modul" },
  { id: "response-style", titlu: "Mod Oboseală", modul: "response-style.ts", cablare: "modul" },
  { id: "share-intake", titlu: "Share-sheet nativ", modul: "share-intake.ts", cablare: "modul" },
];

export interface RezultatValidare {
  ok: boolean;
  erori: string[];
}

const CABLARI_VALIDE = ["modul", "flux", "ui"] as const;

function idPentruMesaj(id: unknown, index: number): string {
  if (typeof id === "string" && id.trim().length > 0) {
    return `"${id}"`;
  }
  return `#${index}`;
}

// Validare pura, determinista: ordinea erorilor urmeaza ordinea din lista.
export function valideazaRegistru(
  features: readonly FeatureIntegrata[] = FEATURES
): RezultatValidare {
  const erori: string[] = [];
  const lista: readonly FeatureIntegrata[] = Array.isArray(features) ? features : [];
  const idVazute = new Set<string>();
  const modulVazute = new Set<string>();

  for (let index = 0; index < lista.length; index++) {
    const f = lista[index] as Partial<FeatureIntegrata> | null | undefined;
    const idBrut = f !== null && f !== undefined ? f.id : undefined;
    const eticheta = idPentruMesaj(idBrut, index);

    if (typeof f?.id !== "string" || f.id.trim().length === 0) {
      erori.push(`Feature ${eticheta}: id-ul este gol sau doar spatii.`);
    } else {
      const id = f.id.trim();
      if (idVazute.has(id)) {
        erori.push(`Feature ${eticheta}: id duplicat.`);
      } else {
        idVazute.add(id);
      }
    }

    if (typeof f?.titlu !== "string" || f.titlu.trim().length === 0) {
      erori.push(`Feature ${eticheta}: titlul este gol.`);
    }

    if (typeof f?.modul !== "string" || f.modul.trim().length === 0) {
      erori.push(`Feature ${eticheta}: modulul este gol.`);
    } else {
      const modul = f.modul.trim();
      if (modulVazute.has(modul)) {
        erori.push(`Feature ${eticheta}: modul duplicat ("${modul}").`);
      } else {
        modulVazute.add(modul);
      }
    }

    const cablare = f?.cablare;
    if (
      typeof cablare !== "string" ||
      (CABLARI_VALIDE as readonly string[]).indexOf(cablare) === -1
    ) {
      erori.push(
        `Feature ${eticheta}: cablarea "${String(cablare)}" nu este una dintre ${CABLARI_VALIDE.join(", ")}.`
      );
    }
  }

  return { ok: erori.length === 0, erori };
}

export function sumarFeatures(): { total: number; doarModul: number } {
  return {
    total: FEATURES.length,
    doarModul: FEATURES.filter((f) => f.cablare === "modul").length,
  };
}
