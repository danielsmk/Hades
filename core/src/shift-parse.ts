// Parsare ture din text OCR furnizat (NU OCR real — textul vine de la apelant)
// în ferestre de liniște/trezire. Confirmare întotdeauna necesară; ambiguu =
// întreabă, nu ghicește. Logică pură, data de referință injectată, fără dependențe.
// Limite declarate: înțelege linii „zi/dată + HH:MM-HH:MM" sau „zi liber";
// rotații descrise vag („dimineți", „2-2-3") devin întrebări, nu presupuneri.
// Ferestrele de somn sunt euristici configurabile, nu sfat medical.

export interface OptiuniTure {
  /** Lunea săptămânii de referință, ISO „AAAA-LL-ZZ", pentru zilele săptămânii. */
  luniReferintaISO: string;
  pregatireMin?: number; // implicit 60: trezire cu atât înainte de tură
  somnMin?: number; // implicit 480 (8h)
}

export interface Tura {
  dataISO: string;
  tip: "lucru" | "liber";
  inceputMin: number | null; // minute de la miezul nopții zilei
  sfarsitMin: number | null; // poate depăși 1440 la tura de noapte
  pesteMiezulNoptii: boolean;
  eticheta: string;
}

export interface Fereastra {
  dataISO: string;
  /** Minute față de miezul nopții zilei; pot fi negative sau >1440. */
  deLaMin: number;
  panaLaMin: number;
  deLaEticheta: string;
  panaLaEticheta: string;
  motiv: string;
}

export interface RezultatTure {
  ture: Tura[];
  ferestreLiniste: Fereastra[];
  ferestreTrezire: Fereastra[];
  necesitaConfirmare: true;
  aplicat: false; // parsarea singură nu aplică nimic, niciodată
  ambiguu: boolean;
  intrebari: string[];
  eticheta: string;
}

const ZILE: Record<string, number> = {
  luni: 0, marti: 1, miercuri: 2, joi: 3, vineri: 4, sambata: 5, duminica: 6,
};

function faraDiacritice(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
}

function dataValidaISO(iso: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return false;
  const [a, l, z] = [Number(m[1]), Number(m[2]), Number(m[3])];
  const d = new Date(Date.UTC(a, l - 1, z));
  return d.getUTCFullYear() === a && d.getUTCMonth() === l - 1 && d.getUTCDate() === z;
}

function adaugaZileISO(iso: string, zile: number): string {
  const [a, l, z] = iso.split("-").map(Number);
  const d = new Date(Date.UTC(a, l - 1, z + zile));
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())}`;
}

export function formateazaMinute(min: number): string {
  const zi = Math.floor(min / 1440);
  const inZi = min - zi * 1440;
  const hh = String(Math.floor(inZi / 60)).padStart(2, "0");
  const mm = String(inZi % 60).padStart(2, "0");
  if (zi === 0) return `${hh}:${mm}`;
  if (zi === -1) return `${hh}:${mm} (ziua dinainte)`;
  if (zi === 1) return `${hh}:${mm} (ziua următoare)`;
  return `${hh}:${mm} (${zi > 0 ? "+" : ""}${zi} zile)`;
}

function fereastra(dataISO: string, deLa: number, panaLa: number, motiv: string): Fereastra {
  return {
    dataISO, deLaMin: deLa, panaLaMin: panaLa,
    deLaEticheta: formateazaMinute(deLa), panaLaEticheta: formateazaMinute(panaLa), motiv,
  };
}

export function parseazaTure(textOcr: unknown, optiuni: OptiuniTure): RezultatTure {
  const intrebari: string[] = [];
  const ture: Tura[] = [];
  const gol = (eticheta: string): RezultatTure => ({
    ture, ferestreLiniste: [], ferestreTrezire: [],
    necesitaConfirmare: true, aplicat: false, ambiguu: true, intrebari, eticheta,
  });

  if (typeof textOcr !== "string" || textOcr.trim() === "") {
    intrebari.push("Textul OCR e gol sau invalid — trimite din nou programul.");
    return gol("Nimic de parsat (fail-closed).");
  }
  if (!optiuni || !dataValidaISO(optiuni.luniReferintaISO ?? "")) {
    intrebari.push("Lipsește lunea de referință validă (AAAA-LL-ZZ) pentru zilele săptămânii.");
    return gol("Data de referință invalidă (fail-closed).");
  }
  {
    const d = new Date(`${optiuni.luniReferintaISO}T00:00:00Z`);
    if (d.getUTCDay() !== 1) {
      intrebari.push(`Data de referință ${optiuni.luniReferintaISO} nu este o luni — care e lunea săptămânii de referință?`);
      return gol("Data de referință nu e luni (ambiguu, fail-closed).");
    }
  }
  const pregatire = optiuni.pregatireMin ?? 60;
  const somn = optiuni.somnMin ?? 480;
  if (!Number.isFinite(pregatire) || pregatire < 0 || pregatire > 720 ||
      !Number.isFinite(somn) || somn <= 0 || somn > 1440) {
    intrebari.push("Opțiuni de pregătire/somn în afara intervalului plauzibil.");
    return gol("Opțiuni invalide (fail-closed).");
  }

  const linii = textOcr.split(/\r?\n/).map((l) => l.trim()).filter((l) => l !== "");
  const vazute = new Map<string, Tura>();

  for (const linie of linii) {
    const norm = faraDiacritice(linie);

    // Data explicită: AAAA-LL-ZZ sau ZZ.LL.AAAA sau ZZ.LL
    let dataISO: string | null = null;
    let ziSaptamana: number | null = null;
    const mIso = /\b(\d{4}-\d{2}-\d{2})\b/.exec(linie);
    const mEu = /\b(\d{1,2})\.(\d{1,2})\.(\d{4})\b/.exec(linie);
    const mScurt = mEu ? null : /\b(\d{1,2})\.(\d{1,2})\b(?!\d)/.exec(linie);
    if (mIso) dataISO = mIso[1];
    else if (mEu) dataISO = `${mEu[3]}-${mEu[2].padStart(2, "0")}-${mEu[1].padStart(2, "0")}`;
    else if (mScurt) {
      intrebari.push(`„${linie}": dată fără an — ce an? Nu ghicesc.`);
      continue;
    }
    for (const [nume, idx] of Object.entries(ZILE)) {
      if (new RegExp(`\\b${nume}\\b`).test(norm)) { ziSaptamana = idx; break; }
    }
    if (dataISO && !dataValidaISO(dataISO)) {
      intrebari.push(`„${linie}": data ${dataISO} nu există în calendar.`);
      continue;
    }
    if (dataISO && ziSaptamana !== null) {
      const asteptata = adaugaZileISO(optiuni.luniReferintaISO, ziSaptamana);
      // Verificăm doar ziua săptămânii, nu săptămâna: diferență multiplu de 7.
      const diff = (Date.parse(dataISO) - Date.parse(asteptata)) / 86400000;
      if (diff % 7 !== 0) {
        intrebari.push(`„${linie}": ziua săptămânii nu corespunde datei ${dataISO}. Care e corectă?`);
        continue;
      }
    }
    if (!dataISO && ziSaptamana !== null) {
      dataISO = adaugaZileISO(optiuni.luniReferintaISO, ziSaptamana);
    }

    const eLiber = /\b(liber|odihna|concediu|frei|urlaub)\b/.test(norm);
    const ore = [...linie.matchAll(/\b(\d{1,2}):(\d{2})\b/g)];
    const oreVagi = /\b(dimineata|dupa-amiaza|dupa amiaza|noapte|schimb|tura|rotatie)\b/.test(norm);

    if (!dataISO) {
      intrebari.push(`„${linie}": nu văd ziua sau data — pentru ce zi e?`);
      continue;
    }
    if (eLiber && ore.length === 0) {
      adaugaTura({ dataISO, tip: "liber", inceputMin: null, sfarsitMin: null, pesteMiezulNoptii: false, eticheta: `${dataISO}: liber` });
      continue;
    }
    if (ore.length === 0) {
      intrebari.push(
        oreVagi
          ? `„${linie}": tură fără ore exacte — de la ce oră la ce oră? Nu ghicesc orele tipice.`
          : `„${linie}": nu înțeleg linia — ce tură e în ${dataISO}?`,
      );
      continue;
    }
    if (ore.length !== 2) {
      intrebari.push(`„${linie}": văd ${ore.length} ore, aștept început și sfârșit. Care sunt?`);
      continue;
    }
    const [h1, min1, h2, min2] = [Number(ore[0][1]), Number(ore[0][2]), Number(ore[1][1]), Number(ore[1][2])];
    if (h1 > 23 || h2 > 23 || min1 > 59 || min2 > 59) {
      intrebari.push(`„${linie}": oră imposibilă — verifică OCR-ul.`);
      continue;
    }
    // Format vag „6-14" fără minute e prins mai sus (ore.length===0) ca întrebare.
    const inceput = h1 * 60 + min1;
    let sfarsit = h2 * 60 + min2;
    if (sfarsit === inceput) {
      intrebari.push(`„${linie}": început egal cu sfârșit — tură de 0 sau 24 de ore?`);
      continue;
    }
    const peste = sfarsit < inceput;
    if (peste) sfarsit += 1440;
    if (sfarsit - inceput > 16 * 60) {
      intrebari.push(`„${linie}": tură de peste 16 ore — e corect sau e eroare OCR?`);
      continue;
    }
    adaugaTura({
      dataISO, tip: "lucru", inceputMin: inceput, sfarsitMin: sfarsit, pesteMiezulNoptii: peste,
      eticheta: `${dataISO}: ${formateazaMinute(inceput)}–${formateazaMinute(sfarsit)}${peste ? " (peste miezul nopții)" : ""}`,
    });
  }

  function adaugaTura(t: Tura): void {
    const existenta = vazute.get(t.dataISO);
    if (existenta) {
      const laFel = existenta.tip === t.tip && existenta.inceputMin === t.inceputMin && existenta.sfarsitMin === t.sfarsitMin;
      if (!laFel) {
        intrebari.push(`${t.dataISO}: două ture diferite în aceeași zi („${existenta.eticheta}" vs „${t.eticheta}") — care rămâne?`);
      }
      return; // duplicat identic: o singură dată; conflict: prima rămâne, dar ambiguu
    }
    vazute.set(t.dataISO, t);
    ture.push(t);
  }

  ture.sort((a, b) => a.dataISO.localeCompare(b.dataISO));

  const ferestreLiniste: Fereastra[] = [];
  const ferestreTrezire: Fereastra[] = [];
  for (const t of ture) {
    if (t.tip !== "lucru" || t.inceputMin === null || t.sfarsitMin === null) continue;
    const trezire = t.inceputMin - pregatire;
    ferestreTrezire.push(fereastra(t.dataISO, trezire, t.inceputMin, `Trezire și pregătire înainte de tura de ${formateazaMinute(t.inceputMin)}`));
    if (t.pesteMiezulNoptii || t.inceputMin >= 18 * 60) {
      // Tură de seară/noapte: somnul principal după tură.
      const deLa = t.sfarsitMin + pregatire;
      ferestreLiniste.push(fereastra(t.dataISO, deLa, deLa + somn, "Liniște/somn după tura de noapte"));
    } else {
      ferestreLiniste.push(fereastra(t.dataISO, trezire - somn, trezire, "Liniște/somn înainte de trezire"));
    }
  }

  const ambiguu = intrebari.length > 0;
  return {
    ture, ferestreLiniste, ferestreTrezire,
    necesitaConfirmare: true, aplicat: false, ambiguu, intrebari,
    eticheta: ambiguu
      ? `${ture.length} ture înțelese, ${intrebari.length} întrebări — răspunde înainte de confirmare.`
      : `${ture.length} ture înțelese. Confirmă înainte să se aplice ceva.`,
  };
}

export interface RezultatConfirmare {
  aplicat: boolean;
  eticheta: string;
}

/** Aplicarea cere confirmare explicită ȘI zero ambiguități. */
export function confirma(rezultat: RezultatTure, confirmareExplicita: boolean): RezultatConfirmare {
  if (rezultat.ambiguu || rezultat.intrebari.length > 0) {
    return { aplicat: false, eticheta: "Refuzat: există întrebări nerezolvate; nu aplicăm pe ghicite." };
  }
  if (confirmareExplicita !== true) {
    return { aplicat: false, eticheta: "Refuzat: lipsește confirmarea explicită." };
  }
  if (rezultat.ture.length === 0) {
    return { aplicat: false, eticheta: "Refuzat: nicio tură de aplicat." };
  }
  return { aplicat: true, eticheta: "Confirmat: ferestrele de liniște/trezire pot fi aplicate de apelant." };
}
