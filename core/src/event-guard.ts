// Guard fail-closed pentru liniile din events.jsonl.
// Validare stricta, niciodata arunca exceptii.

export interface GuardedCoreEvent {
  seq: number;
  ts: string;
  type: string;
  mission_id: string | null;
  caused_by: string | null;
  prev_hash: string;
  hash: string;
  payload: Record<string, unknown>;
}

type ParseResult =
  | { ok: true; event: GuardedCoreEvent }
  | { ok: false; reason: string };

// string ne-gol (dupa trim)
function nonEmpty(v: unknown): v is string {
  return typeof v === "string" && v.trim().length > 0;
}

// string sau null
function stringOrNull(v: unknown): v is string | null {
  return v === null || typeof v === "string";
}

// obiect non-null non-array
function plainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

export function parseCoreEvent(line: string): ParseResult {
  // parse JSON
  let raw: unknown;
  try {
    raw = JSON.parse(line);
  } catch {
    return { ok: false, reason: "invalid_json" };
  }

  // forma de baza
  if (!plainObject(raw)) return { ok: false, reason: "not_object" };

  const { seq, ts, type, mission_id, caused_by, prev_hash, hash, payload } = raw;

  if (typeof seq !== "number" || !Number.isInteger(seq) || seq <= 0) {
    return { ok: false, reason: "invalid_seq" };
  }
  if (!nonEmpty(ts) || !Number.isFinite(Date.parse(ts as string)))
    return { ok: false, reason: "invalid_ts" };
  if (!nonEmpty(type)) return { ok: false, reason: "invalid_type" };
  if (!stringOrNull(mission_id)) return { ok: false, reason: "invalid_mission_id" };
  if (!stringOrNull(caused_by)) return { ok: false, reason: "invalid_caused_by" };
  if (!nonEmpty(prev_hash)) return { ok: false, reason: "invalid_prev_hash" };
  if (!nonEmpty(hash)) return { ok: false, reason: "invalid_hash" };
  if (!plainObject(payload)) return { ok: false, reason: "invalid_payload" };

  return {
    ok: true,
    event: {
      seq,
      ts,
      type,
      mission_id: mission_id as string | null,
      caused_by: caused_by as string | null,
      prev_hash,
      hash,
      payload,
    },
  };
}
