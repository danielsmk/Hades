// scope-proof.ts — dovadă de scop: manifest hash înainte/după +
// afirmații „zero mesaje/cloud/joburi” verificate din evenimente furnizate.
import { createHash } from "node:crypto";

export interface IntrareManifest { cale: string; hash: string; bytes?: number }
export type Manifest = IntrareManifest[];

export type FelEveniment = "mesaj-extern" | "apel-cloud" | "job-creat" | "altul";
export interface EvenimentScop { fel: FelEveniment; detaliu?: string; la?: string }

export interface Afirmații {
  zeroMesaje?: boolean;
  zeroCloud?: boolean;
  zeroJoburi?: boolean;
}

export interface DovadăScop {
  ok: boolean;
  culoare: "verde" | "roșu";
  atinseÎnScop: string[];
  atinseÎnAfaraScopului: string[];   // adăugate/modificate/șterse în afara scopului
  adăugate: string[];
  modificate: string[];
  șterse: string[];
  neschimbate: number;
  afirmații: {
    nume: string;
    afirmat: boolean;
    verificabil: boolean;
    adevărat: boolean | null;        // null = nu se poate verifica din evenimente
    evenimenteGăsite: number;
    etichetă: string;
  }[];
  etichetă: string;
}

export function hashConținut(conținut: string | Uint8Array): string {
  return createHash("sha256").update(conținut).digest("hex");
}


/** Verifică forma afirmațiilor: obiect, fiecare cheie cunoscută boolean dacă e prezentă. */
function valideazăAfirmații(af: unknown): void {
  if (af === undefined) return;
  if (!af || Array.isArray(af) || Object.prototype.toString.call(af) !== "[object Object]")
    throw new Error(`Afirmații invalide: se aștepta un obiect.`);
  const o = af as Record<string, unknown>;
  for (const k of ["zeroMesaje", "zeroCloud", "zeroJoburi"])
    if (o[k] !== undefined && typeof o[k] !== "boolean")
      throw new Error(`Afirmații invalide: ${k} trebuie boolean.`);
}

function normalizeazăCale(cale: string): string {
  // Refuză NUL sau orice caracter de control < 0x20, oriunde în cale.
  if (/[\u0000-\u001f]/.test(cale))
    throw new Error(`Cale invalidă în manifest/scop: caracter de control`);
  // normalizează: \\ -> /, colaps ^(\./)+, segmente '.' interioare, slash final
  const c = cale.replace(/\\/g, "/").replace(/^(\.\/)+/, "")
    .split("/").filter((s) => s !== ".").join("/").replace(/\/+$/, "");
  // '..' rămâne refuzat oriunde, verificat după normalizare
  if (!c || c.startsWith("/") || c.split("/").includes(".."))
    throw new Error(`Cale invalidă în manifest/scop: ${cale}`);
  return c;
}

export function construieșteManifest(
  fișiere: { cale: string; conținut?: string | Uint8Array; hash?: string }[],
): Manifest {
  const văzute = new Set<string>();
  return fișiere.map((f) => {
    const cale = normalizeazăCale(f.cale);
    if (văzute.has(cale)) throw new Error(`Cale duplicată în manifest: ${cale}`);
    văzute.add(cale);
    if (f.conținut !== undefined) {
      const buf = typeof f.conținut === "string" ? Buffer.from(f.conținut) : Buffer.from(f.conținut);
      return { cale, hash: hashConținut(buf), bytes: buf.byteLength };
    }
    if (f.hash && /^[0-9a-f]{64}$/.test(f.hash)) return { cale, hash: f.hash };
    throw new Error(`Intrare fără conținut și fără hash valid: ${cale}`);
  }).sort((a, b) => a.cale.localeCompare(b.cale));
}

function înScop(cale: string, scop: string[]): boolean {
  return scop.some((s) => cale === s || cale.startsWith(`${s}/`));
}

export function dovedeșteScop(intrare: {
  scopPermis: string[];              // căi sau prefixe de director permise
  înainte: Manifest;
  după: Manifest;
  /** Obligatorii pentru afirmații; lipsa lor = neverificabil = roșu (fail-closed). */
  evenimente?: EvenimentScop[];
  afirmații?: Afirmații;
}): DovadăScop {
  if (!Array.isArray(intrare.scopPermis) || intrare.scopPermis.length === 0)
    throw new Error("Scop permis gol: refuz (nimic nu e implicit permis).");
  const scop = intrare.scopPermis.map(normalizeazăCale);
  const hartă = (m: Manifest) => {
    const h = new Map<string, string>();
    for (const e of m) {
      const cale = normalizeazăCale(e.cale);
      if (!/^[0-9a-f]{64}$/.test(e.hash)) throw new Error(`Hash invalid la ${cale}.`);
      if (h.has(cale)) throw new Error(`Cale duplicată în manifest: ${cale}`);
      h.set(cale, e.hash);
    }
    return h;
  };
  const a = hartă(intrare.înainte), b = hartă(intrare.după);

  const adăugate: string[] = [], modificate: string[] = [], șterse: string[] = [];
  let neschimbate = 0;
  for (const [cale, hash] of b) {
    if (!a.has(cale)) adăugate.push(cale);
    else if (a.get(cale) === hash) neschimbate++;
    else modificate.push(cale);
  }
  for (const cale of a.keys()) if (!b.has(cale)) șterse.push(cale);
  const atinse = [...adăugate, ...modificate, ...șterse].sort();
  const înAfara = atinse.filter((c) => !înScop(c, scop));
  const înăuntru = atinse.filter((c) => înScop(c, scop));

  if (intrare.evenimente !== undefined) {
    if (!Array.isArray(intrare.evenimente))
      throw new Error("Evenimente invalide: se aștepta un array.");
    for (const ev of intrare.evenimente)
      if (!["mesaj-extern", "apel-cloud", "job-creat", "altul"].includes(ev?.fel))
        throw new Error(`Fel de eveniment necunoscut: ${String(ev?.fel)}`);
  }

  // afirmațiile prezente trebuie să fie boolean; undefined = neafirmat
  valideazăAfirmații(intrare.afirmații);

  const definiții: { nume: string; afirmat: boolean; fel: FelEveniment }[] = [
    { nume: "zero mesaje externe", afirmat: intrare.afirmații?.zeroMesaje === true, fel: "mesaj-extern" },
    { nume: "zero apeluri cloud", afirmat: intrare.afirmații?.zeroCloud === true, fel: "apel-cloud" },
    { nume: "zero joburi create", afirmat: intrare.afirmații?.zeroJoburi === true, fel: "job-creat" },
  ];
  const afirmații = definiții.filter((d) => d.afirmat).map((d) => {
    if (intrare.evenimente === undefined)
      return {
        nume: d.nume, afirmat: true, verificabil: false, adevărat: null, evenimenteGăsite: 0,
        etichetă: `${d.nume}: neverificabil (evenimente nefurnizate)`,
      };
    const găsite = intrare.evenimente.filter((ev) => ev.fel === d.fel).length;
    return {
      nume: d.nume, afirmat: true, verificabil: true, adevărat: găsite === 0,
      evenimenteGăsite: găsite,
      etichetă: găsite === 0 ? `${d.nume}: adevărat (0 evenimente)` : `${d.nume}: FALS (${găsite} evenimente)`,
    };
  });

  const ok = înAfara.length === 0 && afirmații.every((x) => x.adevărat === true);
  return {
    ok, culoare: ok ? "verde" : "roșu",
    atinseÎnScop: înăuntru, atinseÎnAfaraScopului: înAfara,
    adăugate: adăugate.sort(), modificate: modificate.sort(), șterse: șterse.sort(),
    neschimbate, afirmații,
    etichetă: ok
      ? `verde: ${atinse.length} căi atinse, toate în scop`
      : `roșu: ${înAfara.length} căi în afara scopului` +
        (afirmații.some((x) => x.adevărat !== true) ? ", afirmații neadevărate/neverificabile" : ""),
  };
}
