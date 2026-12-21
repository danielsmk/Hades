/**
 * Registru de probe vii — „Nu promite ce n-ai probat azi".
 *
 * Legea Hades: instalat ≠ automatizare; starea se spune cinstit.
 * Fiecare capacitate poartă data ultimei dovezi reale (o probă rulată,
 * cu rezultat și sursă). Ce n-are dovadă proaspătă nu sună „live":
 * se marchează stale / neverificat / picat, iar `canClaim()` e
 * fail-closed — promite doar ce e dovedit în fereastra de prospețime.
 *
 * Principii:
 * - Dovada e un eveniment înregistrat (pass/fail + text + moment),
 *   nu o declarație. Fără eveniment = neverificat, oricât de sigur
 *   ar părea codul.
 * - Un fail după ultimul pass anulează promisiunea imediat, chiar
 *   dacă pass-ul era proaspăt.
 * - Dovada din viitor (ceas greșit / replay) nu contează ca probă.
 * - Istoric mărginit per capacitate; stare serializabilă, ca
 *   registrul să supraviețuiască restartului core-ului.
 *
 * Modul pur: fără I/O, fără ceas propriu (timpul vine ca parametru),
 * testabil determinist. Cablarea (probe reale programate, card în
 * app, blocarea claim-urilor în răspunsuri) e felia următoare.
 */

export type ProbeOutcome = "pass" | "fail";

/** proven = dovadă proaspătă; restul = nu promite. */
export type ProbeState = "proven" | "stale" | "failing" | "never-proven";

export interface Capability {
  id: string;
  /** Numele uman, ex. „Update din app pe S20". */
  label: string;
  /** Ce promite capacitatea, într-o frază. */
  claim: string;
  /** Cât rămâne o dovadă „proaspătă". Implicit 24h. */
  freshWindowMs?: number;
}

export interface ProbeRecord {
  outcome: ProbeOutcome;
  /** Dovada concretă: ce s-a rulat, ce s-a văzut. Obligatorie. */
  evidence: string;
  /** Cine a probat: „test-suite", „lord-pe-s20", „cron-sync"… */
  source: string;
  at: number;
}

export interface CapabilityStatus {
  id: string;
  label: string;
  claim: string;
  state: ProbeState;
  /** Ultima dovadă înregistrată, dacă există. */
  last: ProbeRecord | null;
  /** Vârsta ultimului pass, ms; null dacă n-a trecut niciodată. */
  lastPassAgeMs: number | null;
  /** Eticheta cinstită, gata de afișat. */
  honestLabel: string;
}

const DAY = 24 * 60 * 60 * 1000;
const MAX_FRESH_WINDOW_MS = 30 * DAY;
const MAX_HISTORY = 20;
/** Toleranță de ceas: dovada cu >5 min în viitor e ignorată la stare. */
const FUTURE_SKEW_MS = 5 * 60 * 1000;

/** Fereastra de prospețime: pozitivă, finită, plafonată la 30 zile; altfel implicit DAY. */
function parseFreshWindowMs(v: unknown): number {
  if (typeof v !== "number" || !Number.isFinite(v) || v <= 0) return DAY;
  return Math.min(v, MAX_FRESH_WINDOW_MS);
}

/** Dovadă validă: outcome pass/fail, evidence/source ne-goale, at finit. */
function isValidProbeRecord(r: unknown): r is ProbeRecord {
  if (!r || typeof r !== "object") return false;
  const rec = r as ProbeRecord;
  return (rec.outcome === "pass" || rec.outcome === "fail") &&
    typeof rec.evidence === "string" && rec.evidence.trim() !== "" &&
    typeof rec.source === "string" && rec.source.trim() !== "" &&
    typeof rec.at === "number" && Number.isFinite(rec.at);
}

function parseHistory(v: unknown): ProbeRecord[] {
  if (!Array.isArray(v)) return [];
  return v.filter(isValidProbeRecord)
    .sort((a, b) => a.at - b.at)
    .slice(-MAX_HISTORY);
}

export function formatAge(ms: number): string {
  if (ms < 60_000) return "sub un minut";
  const min = Math.floor(ms / 60_000);
  if (min < 60) return `${min} min`;
  const h = Math.floor(min / 60);
  if (h < 48) return `${h}h`;
  return `${Math.floor(h / 24)}z`;
}

interface Entry {
  cap: Required<Capability>;
  history: ProbeRecord[];
}

export class ProbeRegistry {
  private entries = new Map<string, Entry>();

  /**
   * Înregistrează sau actualizează o capacitate; istoricul se păstrează.
   * Validare înainte de orice mutație: un register invalid aruncă
   * „capacitate invalida” și nu atinge capacitatea existentă.
   */
  register(cap: Capability): void {
    if (!cap || typeof cap !== "object")
      throw new Error("register: capacitate invalida");
    const okText = (v: unknown): v is string =>
      typeof v === "string" && v.trim().length > 0;
    if (!okText(cap.id))
      throw new Error("register: capacitate invalida — id gol sau non-string");
    if (!okText(cap.label))
      throw new Error("register: capacitate invalida — label gol sau non-string");
    if (!okText(cap.claim))
      throw new Error("register: capacitate invalida — claim gol sau non-string");
    if (cap.freshWindowMs !== undefined && !(
      typeof cap.freshWindowMs === "number" && Number.isFinite(cap.freshWindowMs)
      && cap.freshWindowMs > 0
    ))
      throw new Error("register: capacitate invalida — freshWindowMs trebuie finit si > 0");
    const full: Required<Capability> = {
      freshWindowMs: DAY, ...cap,
    };
    const existing = this.entries.get(cap.id);
    if (existing) existing.cap = full;
    else this.entries.set(cap.id, { cap: full, history: [] });
  }

  /**
   * Înregistrează o probă reală. Fail-closed: capacitate necunoscută
   * sau dovadă goală = refuzat (false), nimic nu se scrie.
   */
  record(id: string, rec: ProbeRecord): boolean {
    const e = this.entries.get(id);
    if (!e || !rec.evidence.trim() || !rec.source.trim()) return false;
    // Dovadă cu timp necunoscut sau prea departe în viitor = refuz, nimic scris.
    if (typeof rec.at !== "number" || !Number.isFinite(rec.at)) return false;
    if (rec.at > Date.now() + FUTURE_SKEW_MS) return false;
    e.history.push(rec);
    e.history.sort((a, b) => a.at - b.at);
    if (e.history.length > MAX_HISTORY)
      e.history = e.history.slice(-MAX_HISTORY);
    return true;
  }

  status(id: string, now: number): CapabilityStatus | null {
    const e = this.entries.get(id);
    if (!e) return null;
    // Fail-closed: now nefinit. Fără istoric rămâne never-proven;
    // cu istoric => stale, etichetă cinstită „timp invalid”.
    if (typeof now !== "number" || !Number.isFinite(now)) {
      const lastKnown = e.history.length ? e.history[e.history.length - 1] : null;
      if (!lastKnown) {
        return {
          id: e.cap.id, label: e.cap.label, claim: e.cap.claim,
          state: "never-proven", last: null, lastPassAgeMs: null,
          honestLabel: "neverificat — nicio dovadă înregistrată",
        };
      }
      return {
        id: e.cap.id, label: e.cap.label, claim: e.cap.claim,
        state: "stale", last: lastKnown, lastPassAgeMs: null,
        honestLabel: "stale — timp invalid, nu mai promite",
      };
    }
    // Dovezile din viitor nu dovedesc nimic (ceas greșit / replay).
    const usable = e.history.filter((r) => r.at <= now + FUTURE_SKEW_MS);
    const last = usable.length ? usable[usable.length - 1] : null;
    const lastPass = [...usable].reverse().find((r) => r.outcome === "pass");
    const lastPassAgeMs = lastPass ? Math.max(0, now - lastPass.at) : null;

    let state: ProbeState;
    if (!last) state = "never-proven";
    else if (last.outcome === "fail") state = "failing";
    else if (lastPassAgeMs !== null && lastPassAgeMs <= e.cap.freshWindowMs)
      state = "proven";
    else state = "stale";

    let honestLabel: string;
    if (state === "proven") {
      honestLabel = `dovedit acum ${formatAge(lastPassAgeMs ?? 0)} (${last?.source})`;
    } else if (state === "stale") {
      honestLabel = `stale — ultima dovadă acum ${formatAge(lastPassAgeMs ?? 0)}, nu mai promite`;
    } else if (state === "failing") {
      honestLabel = `picat la ultima probă (${last?.source}): ${last?.evidence}`;
    } else {
      honestLabel = "neverificat — nicio dovadă înregistrată";
    }

    return {
      id: e.cap.id, label: e.cap.label, claim: e.cap.claim,
      state, last, lastPassAgeMs, honestLabel,
    };
  }

  /** Fail-closed: promite doar ce e dovedit proaspăt. */
  canClaim(id: string, now: number): boolean {
    return this.status(id, now)?.state === "proven";
  }

  /** Toate capacitățile, cele nepromisibile primele (ele cer atenție). */
  summary(now: number): {
    proven: CapabilityStatus[];
    notPromisable: CapabilityStatus[];
  } {
    const all = [...this.entries.keys()]
      .map((id) => this.status(id, now)!)
      .sort((a, b) => a.label.localeCompare(b.label));
    return {
      proven: all.filter((s) => s.state === "proven"),
      notPromisable: all.filter((s) => s.state !== "proven"),
    };
  }

  serialize(): string {
    return JSON.stringify([...this.entries.values()]);
  }

  static deserialize(json: string): ProbeRegistry {
    const reg = new ProbeRegistry();
    try {
      const parsed = JSON.parse(json) as Entry[];
      if (!Array.isArray(parsed)) return reg;
      for (const e of parsed) {
        if (!e?.cap?.id) continue;
        reg.entries.set(e.cap.id, {
          cap: { ...e.cap, freshWindowMs: parseFreshWindowMs(e.cap.freshWindowMs) },
          history: parseHistory(e.history),
        });
      }
    } catch { /* stare coruptă: pornim curat, nu crapă core-ul */ }
    return reg;
  }
}
