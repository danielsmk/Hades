// Jurnal idempotent de efecte: o singură execuție per approval_id + args_hash.
// Nu păstrează payload/argumente, doar hash-ul și rezultatul trunchiat.
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
  chmodSync,
} from "node:fs";
import { join } from "node:path";

export type StareJurnal = "prepared" | "started" | "completed" | "uncertain";

export interface IntrareJurnal {
  approval_id: string;
  tool: string;
  args_hash: string;
  state: StareJurnal;
  result?: string;
  result_truncated?: boolean;
  created_at: string;
  updated_at: string;
}

export interface CerereExecutie {
  approvalId: string;
  tool: string;
  argsHash: string;
}

export interface RezultatExecutie {
  state: StareJurnal;
  result?: string;
  replayed?: boolean;
}

const MAX_RESULT = 500;
const NUME_FISIER = "effect-journal.json";
const STARI: StareJurnal[] = ["prepared", "started", "completed", "uncertain"];

function acum(): string {
  return new Date().toISOString();
}

function trunchiaza(result: string): string {
  return result.length > MAX_RESULT ? result.slice(0, MAX_RESULT) : result;
}

function valideazaIntrare(x: unknown): x is IntrareJurnal {
  if (!x || typeof x !== "object" || Array.isArray(x)) return false;
  const e = x as Record<string, unknown>;
  return (
    typeof e.approval_id === "string" &&
    typeof e.tool === "string" &&
    typeof e.args_hash === "string" &&
    typeof e.state === "string" &&
    (STARI as string[]).includes(e.state) &&
    (e.result === undefined || typeof e.result === "string") &&
    (e.result_truncated === undefined || typeof e.result_truncated === "boolean") &&
    typeof e.created_at === "string" &&
    typeof e.updated_at === "string"
  );
}

export class EffectJournal {
  private readonly cale: string;
  private intrari: Record<string, IntrareJurnal> = {};
  // Lock în proces per aprobare: apeluri concurente nu dublează efectul.
  private locks = new Map<string, Promise<unknown>>();

  constructor(dataDir: string) {
    this.cale = join(dataDir, NUME_FISIER);
    // Fișier absent = jurnal gol; JSON corupt = fail-closed (nu ștergem nimic).
    if (!existsSync(this.cale)) return;
    let brut: string;
    try {
      brut = readFileSync(this.cale, "utf8");
    } catch (e) {
      throw new Error(`EFFECT_JOURNAL_READ: ${(e as Error).message}`);
    }
    let parsat: unknown;
    try {
      parsat = JSON.parse(brut);
    } catch (e) {
      throw new Error(`EFFECT_JOURNAL_CORRUPT: ${(e as Error).message}`);
    }
    if (!parsat || typeof parsat !== "object" || Array.isArray(parsat)) {
      throw new Error("EFFECT_JOURNAL_CORRUPT: rădăcină invalidă");
    }
    const entries = (parsat as Record<string, unknown>).entries;
    if (!entries || typeof entries !== "object" || Array.isArray(entries)) {
      throw new Error("EFFECT_JOURNAL_CORRUPT: entries lipsă");
    }
    for (const [id, e] of Object.entries(entries as Record<string, unknown>)) {
      if (!valideazaIntrare(e) || e.approval_id !== id) {
        throw new Error(`EFFECT_JOURNAL_CORRUPT: intrare invalidă ${id}`);
      }
      this.intrari[id] = { ...e };
    }
  }

  /** Scriere atomică: tmp + rename, permisiuni 0600. */
  private persistă(): void {
    const dir = join(this.cale, "..");
    mkdirSync(dir, { recursive: true });
    const tmp = `${this.cale}.tmp.${Date.now()}.${Math.random().toString(36).slice(2)}`;
    const continut = JSON.stringify({ entries: this.intrari }, null, 2);
    writeFileSync(tmp, continut, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, this.cale);
  }

  prepare(approvalId: string, tool: string, argsHash: string): IntrareJurnal {
    const existent = this.intrari[approvalId];
    if (existent) {
      if (existent.args_hash !== argsHash) {
        throw new Error(
          `EFFECT_CONFLICT: ${approvalId} are deja hash ${existent.args_hash}, cerut ${argsHash}`,
        );
      }
      return { ...existent };
    }
    const acumT = acum();
    const intrare: IntrareJurnal = {
      approval_id: approvalId,
      tool,
      args_hash: argsHash,
      state: "prepared",
      created_at: acumT,
      updated_at: acumT,
    };
    this.intrari[approvalId] = intrare;
    this.persistă();
    return { ...intrare };
  }

  markStarted(id: string): void {
    const e = this.intrari[id];
    if (!e) throw new Error(`EFFECT_JOURNAL_UNKNOWN: ${id}`);
    e.state = "started";
    e.updated_at = acum();
    this.persistă();
  }

  markCompleted(id: string, result: string): void {
    const e = this.intrari[id];
    if (!e) throw new Error(`EFFECT_JOURNAL_UNKNOWN: ${id}`);
    e.state = "completed";
    const text = String(result);
    e.result = trunchiaza(text);
    e.result_truncated = text.length > MAX_RESULT;
    e.updated_at = acum();
    this.persistă();
  }

  markUncertain(id: string): void {
    const e = this.intrari[id];
    if (!e) throw new Error(`EFFECT_JOURNAL_UNKNOWN: ${id}`);
    e.state = "uncertain";
    e.updated_at = acum();
    this.persistă();
  }

  get(id: string): IntrareJurnal | undefined {
    const e = this.intrari[id];
    return e ? { ...e } : undefined;
  }

  async executeOnce(
    cerere: CerereExecutie,
    effect: () => Promise<string>,
    reconcile?: () => Promise<string | null>,
  ): Promise<RezultatExecutie> {
    const prev = this.locks.get(cerere.approvalId) ?? Promise.resolve();
    const run = prev.catch(() => {}).then(
      () => this.executeOnceLocked(cerere, effect, reconcile));
    this.locks.set(cerere.approvalId, run);
    try { return await run; }
    finally {
      if (this.locks.get(cerere.approvalId) === run) {
        this.locks.delete(cerere.approvalId);
      }
    }
  }

  private async executeOnceLocked(
    cerere: CerereExecutie,
    effect: () => Promise<string>,
    reconcile?: () => Promise<string | null>,
  ): Promise<RezultatExecutie> {
    const { approvalId, tool, argsHash } = cerere;
    const existent = this.intrari[approvalId];

    // Conflict de hash: respins înainte de orice efect.
    if (existent && existent.args_hash !== argsHash) {
      throw new Error(
        `EFFECT_CONFLICT: ${approvalId} are deja hash ${existent.args_hash}, cerut ${argsHash}`,
      );
    }

    if (existent) {
      if (existent.state === "completed") {
        if (existent.result_truncated === true) {
          return { state: "uncertain", replayed: true };
        }
        return { state: "completed", result: existent.result, replayed: true };
      }
      if (existent.state === "uncertain") {
        return { state: "uncertain" };
      }
      if (existent.state === "started") {
        // Fereastră de crash: reconciliem dacă se poate, altfel marcam uncertain.
        if (reconcile) {
          const gasit = await reconcile();
          if (typeof gasit === "string") {
            this.markCompleted(approvalId, gasit);
            return { state: "completed", result: gasit, replayed: true };
          }
        }
        this.markUncertain(approvalId);
        return { state: "uncertain" };
      }
      // prepared: continuă mai jos, fără a re-prepare.
    } else {
      this.prepare(approvalId, tool, argsHash);
    }

    // Persistăm started înainte de efect.
    this.markStarted(approvalId);
    const rezultat = await effect();
    this.markCompleted(approvalId, rezultat);
    return { state: "completed", result: rezultat };
  }
}
