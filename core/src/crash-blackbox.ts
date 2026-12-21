// Cutie neagră de crash: buffer circular cu ultimele evenimente, fără
// conținut de mesaje (câmpurile sensibile sunt redactate la înregistrare
// ȘI la import). Raportul se pregătește la repornire, dar trimiterea cere
// consimțământ explicit (tap) — modulul nu trimite nimic singur.

export interface EvenimentBrut {
  tip: string;
  laMs: number;
  detalii?: Record<string, unknown>;
}

export interface Eveniment {
  tip: string;
  laMs: number;
  detalii: Record<string, unknown>;
}

export interface RaportCrash {
  eticheta: string;
  generatLaMs: number;
  evenimente: Eveniment[];
  /** Trimiterea rămâne la decizia utilizatorului, prin tap. */
  necesitaConsimtamant: true;
}

export type RezultatTrimitere =
  | { pregatit: true; eticheta: string; incarcatura: RaportCrash }
  | { pregatit: false; eticheta: string; motiv: string };

const CHEIE_SENSIBILA =
  /(token|secret|password|passwd|auth|cookie|session|credential|api[_-]?key|private|mesaj|message|continut|content|text|body|prompt|raspuns|response)/i;
const VALOARE_SENSIBILA = /^(bearer\s+\S+|sk-[A-Za-z0-9_-]{8,}|[A-Za-z0-9_-]{40,})$/i;
export const REDACTAT = "[redactat]";

function redacteazaValoare(valoare: unknown, adancime: number): unknown {
  if (adancime > 4) return REDACTAT;
  if (typeof valoare === "string")
    return VALOARE_SENSIBILA.test(valoare.trim())
      ? REDACTAT : valoare.slice(0, 200);
  if (typeof valoare === "number" || typeof valoare === "boolean" || valoare === null)
    return valoare;
  if (Array.isArray(valoare))
    return valoare.slice(0, 20).map((v) => redacteazaValoare(v, adancime + 1));
  if (typeof valoare === "object") {
    const rezultat: Record<string, unknown> = {};
    for (const [cheie, v] of Object.entries(valoare as Record<string, unknown>).slice(0, 30))
      rezultat[cheie] = CHEIE_SENSIBILA.test(cheie)
        ? REDACTAT : redacteazaValoare(v, adancime + 1);
    return rezultat;
  }
  return REDACTAT; // funcții, simboluri, undefined: nu intră în raport
}

export function redacteazaDetalii(
  detalii: Record<string, unknown> | undefined,
): Record<string, unknown> {
  return redacteazaValoare(detalii ?? {}, 0) as Record<string, unknown>;
}

/** Validare fail-closed a unui raport venit (posibil din JSON). */
function motivRaportInvalid(raport: unknown): string | undefined {
  if (!raport || typeof raport !== "object" || Array.isArray(raport))
    return "Raport de crash invalid (nu e obiect)";
  const r = raport as Record<string, unknown>;
  if (r.necesitaConsimtamant !== true)
    return "Raportul nu cere consimțământ explicit";
  if (typeof r.generatLaMs !== "number" || !Number.isFinite(r.generatLaMs))
    return "Raport de crash invalid (generatLaMs)";
  if (!Array.isArray(r.evenimente))
    return "Raport de crash invalid (evenimente)";
  for (const e of r.evenimente) {
    if (!e || typeof e !== "object" || Array.isArray(e))
      return "Raport de crash invalid (eveniment)";
    const ev = e as Record<string, unknown>;
    if (typeof ev.tip !== "string" || !ev.tip.trim())
      return "Raport de crash invalid (tip eveniment)";
    if (typeof ev.laMs !== "number" || !Number.isFinite(ev.laMs))
      return "Raport de crash invalid (laMs eveniment)";
    // detalii absente = ok; altfel trebuie obiect plain (nu string/numar/null/array).
    if (ev.detalii !== undefined
      && (!ev.detalii || typeof ev.detalii !== "object" || Array.isArray(ev.detalii)))
      return "Raport de crash invalid (detaliile evenimentului)";
  }
  return undefined;
}

/** Copie nouă, cu detaliile RE-redactate (nu referința originală). */
function copieRedactata(raport: RaportCrash): RaportCrash {
  // raport a trecut de motivRaportInvalid: obiect cu etichetă opțională din JSON.
  const eticheta = (raport as { eticheta?: unknown }).eticheta;
  return {
    eticheta: typeof eticheta === "string" && eticheta.trim()
      ? eticheta : "Raport de crash pregătit",
    generatLaMs: raport.generatLaMs,
    necesitaConsimtamant: true,
    evenimente: raport.evenimente.map((e) => ({
      tip: e.tip.trim().slice(0, 80),
      laMs: e.laMs,
      detalii: redacteazaDetalii(e.detalii),
    })),
  };
}

export class CutieNeagraCrash {
  readonly capacitate: number;
  private buffer: Eveniment[] = [];
  private oprireCurata = false;

  constructor(capacitate = 100) {
    this.capacitate = Number.isInteger(capacitate)
      ? Math.min(Math.max(capacitate, 1), 1000) : 100;
  }

  /** Înregistrează un eveniment; cele mai vechi ies din buffer. */
  inregistreaza(eveniment: EvenimentBrut): boolean {
    if (!eveniment.tip?.trim() || !Number.isFinite(eveniment.laMs)) return false;
    this.buffer.push({
      tip: eveniment.tip.trim().slice(0, 80),
      laMs: eveniment.laMs,
      detalii: redacteazaDetalii(eveniment.detalii),
    });
    if (this.buffer.length > this.capacitate)
      this.buffer.splice(0, this.buffer.length - this.capacitate);
    this.oprireCurata = false;
    return true;
  }

  evenimente(): Eveniment[] {
    return this.buffer.map((e) => ({ ...e, detalii: { ...e.detalii } }));
  }

  /** Marchează oprirea normală; fără ea, repornirea presupune crash. */
  marcheazaOprireCurata(): void {
    this.oprireCurata = true;
  }

  /** Snapshot serializabil pentru persistare injectată de apelant. */
  exportaSnapshot(): string {
    return JSON.stringify({
      capacitate: this.capacitate,
      oprireCurata: this.oprireCurata,
      evenimente: this.buffer,
    });
  }

  /** Import fail-closed: snapshot invalid = cutie goală; redactează din nou. */
  static importaSnapshot(json: string): CutieNeagraCrash {
    try {
      const date = JSON.parse(json) as {
        capacitate?: number; oprireCurata?: boolean; evenimente?: EvenimentBrut[];
      };
      const cutie = new CutieNeagraCrash(date.capacitate ?? 100);
      if (Array.isArray(date.evenimente))
        for (const e of date.evenimente.slice(-cutie.capacitate))
          cutie.inregistreaza(e);
      if (date.oprireCurata === true) cutie.marcheazaOprireCurata();
      return cutie;
    } catch {
      return new CutieNeagraCrash();
    }
  }

  /**
   * La repornire: raport doar dacă oprirea anterioară n-a fost curată
   * și există evenimente. Altfel undefined — nimic de raportat.
   */
  raportLaRepornire(acumMs: number): RaportCrash | undefined {
    if (this.oprireCurata || this.buffer.length === 0 || !Number.isFinite(acumMs))
      return undefined;
    return {
      eticheta: "Raport de crash pregătit",
      generatLaMs: acumMs,
      evenimente: this.evenimente(),
      necesitaConsimtamant: true,
    };
  }

  /** Pregătește încărcătura DOAR cu consimțământ explicit (tap). Nu trimite. */
  pregatesteTrimitere(
    raport: RaportCrash | undefined, consimtamantExplicit: boolean,
  ): RezultatTrimitere {
    if (!raport)
      return { pregatit: false, eticheta: "Trimitere refuzată",
        motiv: "Nu există niciun raport de crash" };
    if (consimtamantExplicit !== true)
      return { pregatit: false, eticheta: "Trimitere refuzată",
        motiv: "Lipsește consimțământul explicit (tap)" };
    // Raportul poate veni din JSON: validare fail-closed înainte de orice.
    const motiv = motivRaportInvalid(raport);
    if (motiv)
      return { pregatit: false, eticheta: "Trimitere refuzată", motiv };
    return {
      pregatit: true, eticheta: "Raport gata de trimis",
      incarcatura: copieRedactata(raport),
    };
  }
}
