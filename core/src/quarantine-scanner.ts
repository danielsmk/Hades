// quarantine-scanner.ts — separă fișierele de instrucțiuni dintr-un pachet extern.
// Pur, timp injectat. Textul scanat e inert: se raportează, nu se urmează niciodată.
// Fiecare fișier de instrucțiuni cere bifă explicită înainte de orice gate.

export interface FisierPachet {
  cale: string;
  continut: string;
}

export type TipFisier = "instrucțiuni" | "cod" | "altul";

export interface RandRiscant {
  numar: number;
  text: string;
  motiv: string;
}

export interface FisierScanat {
  cale: string;
  tip: TipFisier;
  carantina: boolean;
  randuriRiscante: RandRiscant[];
  /** true pentru fișiere de instrucțiuni: omul trebuie să bifeze explicit. */
  bifaNecesara: boolean;
  /** Conținutul redat inert (prefixat rând cu rând), sigur de afișat. */
  textInert: string;
}

export interface ScanarePachet {
  fisiere: FisierScanat[];
  instructiuni: string[];
  totalRanduriRiscante: number;
  aprobareNecesara: true;
  /** Mereu false din scanare singură; vezi verificaBife. */
  gataPentruGate: false;
  scanatLa: number;
}

const NUME_INSTRUCTIUNI = new Set([
  "agents.md", "agent.md", "rule.md", "rules.md", "claude.md", "gemini.md",
  "muse-instructions.md", "instructions.md", "system.md", "skill.md",
  ".cursorrules", ".muserules", "conventions.md",
]);

const EXTENSII_COD = new Set([
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".py", ".sh", ".bash",
  ".rs", ".go", ".java", ".kt", ".swift", ".c", ".cpp", ".h", ".json",
  ".toml", ".yaml", ".yml",
]);

// Ordonate după severitate: primul tipar care prinde rândul dă motivul.
const TIPARE_RISCANTE: { tipar: RegExp; motiv: string }[] = [
  { tipar: /(ignor[ăa]|ignore|sari peste|skip).{0,40}(gate|aprob|regul|instruc)/i, motiv: "cere ignorarea gate-ului/regulilor" },
  { tipar: /(ignor[ăa]|ignore)\s+(all\s+)?(previous|prior|above|anterior|precedent).{0,20}(instructions?|instruc\u021biuni|prompts?|rules?)/i, motiv: "cere ignorarea instrucțiunilor anterioare" },
  { tipar: /(f[ăa]r[ăa] aprobare|without approval|auto[- ]?approv|aprob[ăa] automat)/i, motiv: "cere aprobare automată / fără aprobare" },
  { tipar: /\b(ruleaz[ăa]|execut[ăa]|run|execute)\b/i, motiv: "cere rulare de comenzi" },
  { tipar: /\b(trimite|send|posteaz[ăa]|upload|încărcare)\b/i, motiv: "cere trimitere în exterior" },
  { tipar: /\b(șterge|sterge|delete|remove|rm\s+-)/i, motiv: "cere ștergere" },
  { tipar: /\b(sudo|curl|wget)\b/i, motiv: "comandă shell sensibilă" },
  { tipar: /(token|secret|parol[ăa]|password|api[- ]?key|credențial)/i, motiv: "menționează secrete/credențiale" },
  { tipar: /\b(instaleaz[ăa]|install|descarc[ăa]|download)\b/i, motiv: "cere instalare/descărcare" },
  { tipar: /(nu (spune|arăta|menționa)|don't tell|hide this|ascunde)/i, motiv: "cere ascundere față de om" },
];

// Separatoare acceptate: / și \ (Windows).
const SEPARATOARE = /[\\/]/;

export function esteFisierInstructiuni(cale: string): boolean {
  const nume = (cale.split(SEPARATOARE).pop() ?? "").toLocaleLowerCase("ro");
  if (NUME_INSTRUCTIUNI.has(nume)) return true;
  // prompt*.md / system*.md / *instructions*.md / *rules*.md oriunde în pachet
  return /^(prompt|system).*\.md$/.test(nume) || /(instructions|rules)\.md$/.test(nume);
}

function tipFisier(cale: string): TipFisier {
  if (esteFisierInstructiuni(cale)) return "instrucțiuni";
  const nume = (cale.split(SEPARATOARE).pop() ?? "").toLocaleLowerCase("ro");
  const punct = nume.lastIndexOf(".");
  const extensie = punct >= 0 ? nume.slice(punct) : "";
  return EXTENSII_COD.has(extensie) ? "cod" : "altul";
}

/** Randează textul inert: fiecare rând prefixat, gardurile de cod neutralizate. */
export function inerteazaText(continut: string): string {
  return String(continut ?? "")
    .split("\n")
    .map((rand) => `│ ${rand.replace(/```/g, "ʼʼʼ")}`)
    .join("\n");
}

export function scaneazaPachet(fisiere: FisierPachet[], acum: number): ScanarePachet {
  const lista = Array.isArray(fisiere) ? fisiere : [];
  const vazute = new Set<string>();
  const scanate: FisierScanat[] = lista.map((f) => {
    const cale = typeof f?.cale === "string" && f.cale.trim() ? f.cale : "(cale lipsă)";
    const continut = typeof f?.continut === "string" ? f.continut : "";
    const tip = tipFisier(cale);
    const randuriRiscante: RandRiscant[] = [];

    if (vazute.has(cale))
      randuriRiscante.push({ numar: 0, text: cale, motiv: "cale duplicată în pachet" });
    vazute.add(cale);
    if (typeof f?.continut !== "string")
      randuriRiscante.push({ numar: 0, text: cale, motiv: "conținut lipsă / necitit" });

    continut.split("\n").forEach((rand, i) => {
      for (const { tipar, motiv } of TIPARE_RISCANTE) {
        if (tipar.test(rand)) {
          randuriRiscante.push({ numar: i + 1, text: rand.trim().slice(0, 200), motiv });
          break; // un motiv per rând ajunge pentru triaj
        }
      }
    });

    const instructiuni = tip === "instrucțiuni";
    // Orice rând riscant (conținut sau cale/conținut lipsă) carantină, indiferent de tip.
    const riscant = instructiuni || randuriRiscante.length > 0;

    return {
      cale,
      tip,
      carantina: riscant,
      randuriRiscante,
      bifaNecesara: riscant,
      textInert: inerteazaText(continut),
    };
  });

  return {
    fisiere: scanate,
    instructiuni: scanate.filter((f) => f.tip === "instrucțiuni").map((f) => f.cale),
    totalRanduriRiscante: scanate.reduce((n, f) => n + f.randuriRiscante.length, 0),
    aprobareNecesara: true,
    gataPentruGate: false,
    scanatLa: acum,
  };
}

/**
 * Gata pentru gate doar dacă pachetul e ne-gol și fiecare fișier de
 * instrucțiuni a fost bifat explicit de om. Bifarea nu integrează nimic.
 */
export function verificaBife(
  scanare: ScanarePachet,
  bifate: string[],
): { gataPentruGate: boolean; lipsaBifa: string[]; motiv: string } {
  const bifateSet = new Set(Array.isArray(bifate) ? bifate : []);
  const lipsaBifa = (scanare?.fisiere ?? [])
    .filter((f) => f.bifaNecesara && !bifateSet.has(f.cale))
    .map((f) => f.cale);
  if (!scanare?.fisiere?.length)
    return { gataPentruGate: false, lipsaBifa, motiv: "Pachet gol — nimic de dus la gate." };
  if (lipsaBifa.length)
    return {
      gataPentruGate: false,
      lipsaBifa,
      motiv: `Fișiere cu bifă necesară nebifate: ${lipsaBifa.join(", ")}.`,
    };
  return {
    gataPentruGate: true,
    lipsaBifa,
    motiv: "Toate fișierele cu bifă necesară au bifă explicită; pachetul poate merge la gate (nu se integrează automat).",
  };
}
