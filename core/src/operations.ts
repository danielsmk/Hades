/**
 * Registru de operații idempotente (felia 1, recuperare după deconectare).
 *
 * Contract (harvest de protocol, nu cod: nanoMuse Hub docs — turn_id
 * persistent, `task.status` după deconectare, reutilizarea ID-ului cu
 * alt payload = conflict, turn întrerupt după restart nu se re-execută;
 * GPL-3.0, deci doar contractul, implementare proprie):
 *
 * - Fiecare operație (misiune / aprobare / acțiune device) are un
 *   `operation_id` persistent: furnizat de client (cheie de idempotență)
 *   sau generat de server (UUID complet). ID-ul NU acordă permisiuni:
 *   decizia de aprobare cere în continuare digestul exact.
 * - Aceeași cheie + același payload = aceeași operație, fără efect nou
 *   (retry după livrare incertă e sigur). Aceeași cheie + alt payload =
 *   conflict 409, fără efect.
 * - Starea rămâne identificabilă per ID și după stare terminală /
 *   restart (registrul e persistat în state.json, cu retenție plafonată;
 *   operațiile neterminale nu se evacuează niciodată).
 * - Livrare incertă (acțiune device livrată, ACK pierdut; tool pornit,
 *   crash înainte de confirmare) = `delivered_uncertain` / `uncertain`:
 *   NU se re-livrează / re-execută automat. Clientul întreabă statusul
 *   per ID și decide explicit (ACK / anulare), nu ghicește.
 */
import { createHash, randomUUID } from "node:crypto";

export type OperationKind = "mission" | "approval";

export type OperationState =
  | "queued" | "running" | "awaiting_approval" | "approved_pending_exec"
  | "executing" | "pending_device" | "delivered_uncertain"
  | "done" | "error" | "rejected" | "timeout" | "cancelled" | "uncertain";

export const TERMINAL_STATES: ReadonlySet<OperationState> = new Set([
  "done", "error", "rejected", "timeout", "cancelled", "uncertain",
]);

export interface OperationRecord {
  operation_id: string;
  kind: OperationKind;
  /** ID-ul legacy al resursei (misiune / aprobare, 8 caractere). */
  ref_id: string;
  tool?: string;
  /** Amprenta payload-ului de acceptare (conflict la reutilizare). */
  payload_hash: string;
  state: OperationState;
  created_at: string;
  updated_at: string;
  mission_id?: string | null;
  device_id?: string;
  /** Decizia de aprobare înregistrată (pentru replay idempotent). */
  decision?: "approve" | "reject";
  /**
   * Digestul de aprobare, intern: verifică replay-ul deciziei după
   * restart. NICIODATĂ expus în vederea publică de status.
   */
  approval_digest?: string;
  proposal_id?: string;
  /** Snapshot mic, fără secrete (ex. candidatul de update publicat). */
  snapshot?: Record<string, unknown>;
  detail?: string;
  /** Efectul poate să fi avut loc deși starea e terminală (anulare după livrare). */
  effect_uncertain?: boolean;
  deliveries: number;
}

/** Vederea publică: fără digest, fără amprenta payload-ului, fără snapshot. */
export interface OperationStatus {
  operation_id: string;
  kind: OperationKind;
  ref_id: string;
  tool: string | null;
  state: OperationState;
  terminal: boolean;
  created_at: string;
  updated_at: string;
  mission_id: string | null;
  device_id: string | null;
  decision: "approve" | "reject" | null;
  detail: string | null;
  effect_uncertain: boolean;
  deliveries: number;
}

export class OperationConflictError extends Error {
  readonly code = "IDEMPOTENCY_CONFLICT";
  readonly http = 409;
  constructor(operationId: string) {
    super(`operation_id ${operationId} reutilizat cu alt payload; refuzat fără efect`);
  }
}

export class OperationIdError extends Error {
  readonly code = "OPERATION_ID_INVALID";
  readonly http = 400;
  constructor() {
    super("operation_id invalid: 8–128 caractere [A-Za-z0-9._-]");
  }
}

const OPERATION_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{7,127}$/;
const HASH_RE = /^[0-9a-f]{64}$/i;
const VALID_STATES: ReadonlySet<string> = new Set<OperationState>([
  "queued", "running", "awaiting_approval", "approved_pending_exec",
  "executing", "pending_device", "delivered_uncertain",
  "done", "error", "rejected", "timeout", "cancelled", "uncertain",
]);
function validRestorable(r: OperationRecord): boolean {
  const kindOk = r.kind === "mission" || r.kind === "approval";
  const stateOk = typeof r.state === "string" && VALID_STATES.has(r.state);
  const hashOk = typeof r.payload_hash === "string" && HASH_RE.test(r.payload_hash);
  const deliverables = r.deliveries ?? 0;
  const deliveriesOk = Number.isInteger(deliverables) && deliverables >= 0;
  const idOk = typeof r.operation_id === "string" && r.operation_id.trim() !== "";
  const refOk = typeof r.ref_id === "string" && r.ref_id.trim() !== "";
  const timestampsOk = typeof r.created_at === "string" && Number.isFinite(Date.parse(r.created_at))
    && typeof r.updated_at === "string" && Number.isFinite(Date.parse(r.updated_at));
  return kindOk && stateOk && hashOk && deliveriesOk && idOk && refOk && timestampsOk;
}

/** Cheia clientului, validată; absentă = UUID generat de server. */
export function resolveOperationId(input?: string | null): string {
  if (input === undefined || input === null || input === "") return randomUUID();
  if (typeof input !== "string" || !OPERATION_ID_RE.test(input)) {
    throw new OperationIdError();
  }
  return input;
}

/** JSON canonic (chei sortate recursiv) pentru amprenta payload-ului. */
function canonical(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return "[" + value.map(canonical).join(",") + "]";
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return "{" + entries.map(([k, v]) => JSON.stringify(k) + ":" + canonical(v)).join(",") + "}";
}

export function payloadHash(value: unknown): string {
  return createHash("sha256").update(canonical(value)).digest("hex");
}

const nowIso = () => new Date().toISOString();
/** Retenție: ultimele atâtea operații terminale; neterminalele rămân mereu. */
export const OPERATIONS_RETENTION = 1000;

export class OperationLedger {
  private byId = new Map<string, OperationRecord>();

  /**
   * Acceptare idempotentă: prima dată creează înregistrarea, retry-ul cu
   * același payload o returnează pe cea existentă (`created:false`, fără
   * efect nou la apelant), alt payload cu aceeași cheie = conflict.
   */
  claim(input: {
    operation_id: string; kind: OperationKind; ref_id: string;
    tool?: string; payload_hash: string; state: OperationState;
    mission_id?: string | null; device_id?: string;
    approval_digest?: string; proposal_id?: string;
    snapshot?: Record<string, unknown>;
  }): { op: OperationRecord; created: boolean } {
    const existing = this.byId.get(input.operation_id);
    if (existing) {
      if (existing.kind !== input.kind || existing.payload_hash !== input.payload_hash) {
        throw new OperationConflictError(input.operation_id);
      }
      return { op: existing, created: false };
    }
    const op: OperationRecord = {
      operation_id: input.operation_id, kind: input.kind, ref_id: input.ref_id,
      tool: input.tool, payload_hash: input.payload_hash, state: input.state,
      created_at: nowIso(), updated_at: nowIso(),
      mission_id: input.mission_id ?? null, device_id: input.device_id,
      approval_digest: input.approval_digest, proposal_id: input.proposal_id,
      snapshot: input.snapshot, deliveries: 0,
    };
    this.byId.set(op.operation_id, op);
    return { op, created: true };
  }

  /**
   * Eliberează un claim proaspăt când validarea de după acceptare refuză
   * propunerea (ex. downgrade): cheia nu rămâne blocată pe o operație
   * care n-a existat. Doar cât e încă awaiting_approval, fără decizie.
   */
  release(operationId: string): void {
    const op = this.byId.get(operationId);
    if (op && op.state === "awaiting_approval" && !op.decision) {
      this.byId.delete(operationId);
    }
  }

  /** Căutare după operation_id sau după ref_id legacy (misiune/aprobare). */
  get(idOrRef: string): OperationRecord | null {
    const direct = this.byId.get(idOrRef);
    if (direct) return direct;
    let match: OperationRecord | null = null;
    for (const op of this.byId.values()) {
      if (op.ref_id === idOrRef) {
        if (match) return null;
        match = op;
      }
    }
    return match;
  }

  update(operationId: string, patch: Partial<OperationRecord>): OperationRecord | null {
    const op = this.byId.get(operationId);
    if (!op) return null;
    Object.assign(op, patch, { updated_at: nowIso() });
    return op;
  }

  /** Tranziție de stare + detaliu, într-un singur loc. */
  transition(operationId: string, state: OperationState,
             detail?: string): OperationRecord | null {
    return this.update(operationId, {
      state, ...(detail !== undefined ? { detail: detail.slice(0, 300) } : {}),
    });
  }

  status(idOrRef: string): OperationStatus | null {
    const op = this.get(idOrRef);
    if (!op) return null;
    return {
      operation_id: op.operation_id, kind: op.kind, ref_id: op.ref_id,
      tool: op.tool ?? null, state: op.state,
      terminal: TERMINAL_STATES.has(op.state),
      created_at: op.created_at, updated_at: op.updated_at,
      mission_id: op.mission_id ?? null, device_id: op.device_id ?? null,
      decision: op.decision ?? null, detail: op.detail ?? null,
      effect_uncertain: op.effect_uncertain === true,
      deliveries: op.deliveries,
    };
  }

  all(): OperationRecord[] { return [...this.byId.values()]; }

  serialize(): OperationRecord[] {
    const ops = this.all();
    const terminal = ops.filter((o) => TERMINAL_STATES.has(o.state));
    const excess = terminal.length - OPERATIONS_RETENTION;
    if (excess <= 0) return ops;
    const evict = new Set(terminal.slice(0, excess).map((o) => o.operation_id));
    return ops.filter((o) => !evict.has(o.operation_id));
  }

  /** Întoarce numărul de duplicate sărite (ref_id deja prezent; prima câștigă). */
  restore(records: unknown): number {
    if (!Array.isArray(records)) return 0;
    const refIds = new Set<string>();
    for (const op of this.byId.values()) refIds.add(op.ref_id);
    let sarite = 0;
    for (const r of records as OperationRecord[]) {
      if (!r || typeof r.operation_id !== "string" || typeof r.ref_id !== "string") { sarite++; continue; }
      if (!validRestorable(r)) { sarite++; continue; }
      if (this.byId.has(r.operation_id) || refIds.has(r.ref_id)) { sarite++; continue; }
      this.byId.set(r.operation_id, { ...r, deliveries: r.deliveries ?? 0 });
      refIds.add(r.ref_id);
    }
    return sarite;
  }
}
