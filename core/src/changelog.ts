// changelog.ts — intrări de changelog din manifeste de patch, în română simplă.
// Pur, timp injectat. Nimic nu se publică automat: aprobarea omului e mereu necesară.

export interface ManifestPatch {
  titlu?: string;
  problema?: string;
  /** Ori numere {trecute, totale}, ori lista numelor de teste rulate. */
  teste?: { trecute: number; totale: number } | string[];
  hash?: string;
  /** Ce n-a fost testat: listă de zone, un text liber, sau true = nimic testat. */
  netestat?: string[] | string | boolean;
  agent?: string;
}

export interface IntrareChangelog {
  titlu: string;
  problema: string;
  teste: string;
  hash: string;
  netestat: string;
  agent: string | null;
  completa: boolean;
  lipsuri: string[];
}

export interface ChangelogGenerat {
  text: string;
  intrari: IntrareChangelog[];
  publicareAutomata: false;
  aprobareNecesara: true;
  /** false dacă vreo intrare e incompletă sau lista e goală. */
  gataDePublicare: boolean;
  generatLa: number;
}

/** O singură linie, fără marcaje care ar putea injecta titluri/liste în markdown. */
function oLinie(valoare: unknown): string {
  if (typeof valoare !== "string") return "";
  return valoare.replace(/\s+/g, " ").replace(/^[#>\-*+\s]+/, "").trim();
}

function descrieTeste(m: ManifestPatch, lipsuri: string[]): string {
  if (Array.isArray(m.teste)) {
    const nume = m.teste.map(oLinie).filter(Boolean);
    if (!nume.length) {
      lipsuri.push("teste");
      return "netestat (nicio listă de teste)";
    }
    return `${nume.length} teste rulate: ${nume.join(", ")}`;
  }
  if (m.teste && Number.isFinite(m.teste.trecute) && Number.isFinite(m.teste.totale)) {
    const { trecute, totale } = m.teste;
    if (totale <= 0 || trecute < 0 || trecute > totale) {
      lipsuri.push("teste");
      return `numere de teste invalide (${trecute}/${totale})`;
    }
    return trecute === totale
      ? `${trecute}/${totale} teste trecute`
      : `${trecute}/${totale} teste trecute — ${totale - trecute} picate`;
  }
  lipsuri.push("teste");
  return "netestat (manifestul nu spune ce s-a testat)";
}

function descrieNetestat(m: ManifestPatch): string {
  if (m.netestat === true) return "nimic testat încă";
  if (typeof m.netestat === "string") {
    const zona = oLinie(m.netestat);
    return zona ? `zone netestate: ${zona}` : "nimic declarat";
  }
  if (Array.isArray(m.netestat)) {
    const zone = m.netestat.map(oLinie).filter(Boolean);
    return zone.length ? zone.join("; ") : "nimic declarat";
  }
  return "nimic declarat";
}

export function genereazaChangelog(
  manifeste: ManifestPatch[],
  optiuni: { acum: number; versiune?: string },
): ChangelogGenerat {
  const lista = Array.isArray(manifeste) ? manifeste : [];
  const intrari: IntrareChangelog[] = lista.map((m) => {
    const lipsuri: string[] = [];
    const titlu = oLinie(m?.titlu);
    const problema = oLinie(m?.problema);
    const hash = oLinie(m?.hash);
    if (!titlu) lipsuri.push("titlu");
    if (!problema) lipsuri.push("problemă");
    if (!hash) lipsuri.push("hash");
    const teste = descrieTeste(m ?? {}, lipsuri);
    return {
      titlu: titlu || "(fără titlu)",
      problema: problema || "(problema nedeclarată)",
      teste,
      hash: hash || "(hash lipsă)",
      netestat: descrieNetestat(m ?? {}),
      agent: oLinie(m?.agent) || null,
      completa: lipsuri.length === 0,
      lipsuri,
    };
  });

  const acumValid = typeof optiuni?.acum === "number" && Number.isFinite(optiuni.acum);
  const data = acumValid
    ? new Date(optiuni.acum).toISOString().slice(0, 10)
    : "dată necunoscută";
  const antet = optiuni?.versiune
    ? `## ${oLinie(optiuni.versiune)} — ${data}`
    : `## Schimbări — ${data}`;

  const randuri: string[] = [antet, ""];
  if (!intrari.length) {
    randuri.push("Nicio schimbare de raportat.");
  }
  for (const i of intrari) {
    randuri.push(`- **${i.titlu}**${i.agent ? ` (de la ${i.agent})` : ""}`);
    randuri.push(`  - Problema: ${i.problema}`);
    randuri.push(`  - Teste: ${i.teste}`);
    randuri.push(`  - Netestat: ${i.netestat}`);
    randuri.push(`  - Hash: \`${i.hash}\``);
    if (!i.completa) randuri.push(`  - ⚠ Incomplet: lipsește ${i.lipsuri.join(", ")}.`);
  }
  randuri.push("", "_Ciornă — publicarea cere aprobarea omului._");

  return {
    text: randuri.join("\n"),
    intrari,
    publicareAutomata: false,
    aprobareNecesara: true,
    gataDePublicare: acumValid && intrari.length > 0 && intrari.every((i) => i.completa),
    generatLa: acumValid ? optiuni.acum : 0,
  };
}
