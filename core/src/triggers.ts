/**
 * Trigger-e locale pentru proactivitate fără cron (gap #5 din coada
 * nanoMuse/OpenMinis/Hades, 2026-12-19).
 *
 * Principii Hades:
 * - Proposal-first: un trigger declanșat produce o PROPUNERE, niciodată
 *   o acțiune executată. Aprobarea rămâne la Lord, prin poarta existentă.
 * - Edge, nu level: device-online/service-up etc. trag o singură dată
 *   la tranziție, nu la fiecare probă care confirmă aceeași stare.
 * - Dedup pe id de eveniment: replay-ul aceluiași eveniment nu re-trage.
 * - Cooldown + plafon zilnic per regulă: proactivitatea nu devine spam.
 * - Ore de liniște: în fereastra quiet, propunerea se amână (deferred),
 *   nu se pierde și nu trezește; flush() o eliberează după fereastră.
 * - Stare serializabilă: motorul supraviețuiește restartului core-ului
 *   fără să re-tragă trigger-ele deja livrate.
 *
 * Modul pur: fără I/O, fără ceas propriu (timpul vine ca parametru),
 * testabil determinist. Cablarea la surse reale (status-bus, webhook,
 * watcher de fișiere) e felia următoare, după aprobarea patch-ului.
 */

export type TriggerKind =
  | "device-online"
  | "device-offline"
  | "service-up"
  | "service-down"
  | "file-changed"
  | "webhook";

export interface TriggerEvent {
  /** Id unic al evenimentului; replay-ul cu același id e dedup-at. */
  id: string;
  kind: TriggerKind;
  /** ex. "S20", "GBrain :3131", "status.json", numele webhook-ului. */
  subject: string;
  detail?: string;
}

export interface TriggerRule {
  id: string;
  kind: TriggerKind;
  /** Subiect exact sau "*" pentru orice subiect de acest tip. */
  subject: string;
  /** Titlul propunerii generate; {subject} și {detail} se substituie. */
  proposalTitle: string;
  /** Minim între două declanșări ale aceleiași reguli. Implicit 0. */
  cooldownMs?: number;
  /** Plafon de declanșări pe zi calendaristică (ora locală a `now`). */
  maxPerDay?: number;
  /** Fereastră de liniște [startHour, endHour), poate trece miezul nopții. */
  quietHours?: { startHour: number; endHour: number };
  enabled?: boolean;
}

export interface TriggerProposal {
  ruleId: string;
  eventId: string;
  kind: TriggerKind;
  subject: string;
  title: string;
  /** Întotdeauna true: trigger-ul propune, Lord aprobă. */
  requiresApproval: true;
  firedAt: number;
}

export type SuppressReason =
  | "duplicate-event"
  | "no-transition"
  | "cooldown"
  | "daily-cap"
  | "rule-disabled"
  | "no-rule";

export interface TriggerOutcome {
  proposals: TriggerProposal[];
  deferred: TriggerProposal[];
  suppressed: { ruleId: string; reason: SuppressReason }[];
}

interface RuleState {
  lastFiredAt: number | null;
  firedDay: string | null;
  firedToday: number;
}

export interface TriggerEngineState {
  seenEventIds: string[];
  /** Ultima stare cunoscută per "kind:subject" pentru edge-detection. */
  lastState: Record<string, string>;
  rules: Record<string, RuleState>;
  deferred: TriggerProposal[];
}

const EDGE_KINDS: ReadonlySet<TriggerKind> = new Set([
  "device-online",
  "device-offline",
  "service-up",
  "service-down",
]);

/** Perechea de stări opuse pentru edge-detection. */
function stateOf(kind: TriggerKind): string | null {
  switch (kind) {
    case "device-online": return "online";
    case "device-offline": return "offline";
    case "service-up": return "up";
    case "service-down": return "down";
    default: return null;
  }
}

function stateKey(kind: TriggerKind, subject: string): string {
  return kind.startsWith("device-") ? `device:${subject}` : `service:${subject}`;
}

function dayKey(now: number): string {
  const d = new Date(now);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

export function inQuietHours(
  quiet: { startHour: number; endHour: number },
  now: number,
): boolean {
  const h = new Date(now).getHours();
  const { startHour, endHour } = quiet;
  if (startHour === endHour) return false;
  return startHour < endHour
    ? h >= startHour && h < endHour
    : h >= startHour || h < endHour;
}

export class TriggerEngine {
  private rules: TriggerRule[];
  private seen = new Set<string>();
  private lastState = new Map<string, string>();
  private ruleState = new Map<string, RuleState>();
  private deferredQueue: TriggerProposal[] = [];

  constructor(rules: TriggerRule[]) {
    const ids = new Set<string>();
    for (const r of rules) {
      if (ids.has(r.id)) throw new Error(`regulă duplicată: ${r.id}`);
      ids.add(r.id);
    }
    this.rules = [...rules];
  }

  evaluate(event: TriggerEvent, now: number): TriggerOutcome {
    const out: TriggerOutcome = { proposals: [], deferred: [], suppressed: [] };

    if (this.seen.has(event.id)) {
      out.suppressed.push({ ruleId: "*", reason: "duplicate-event" });
      return out;
    }

    // Observația edge se înregistrează ÎNTOTDEAUNA (și fără regulă activă),
    // altfel următoarea tranziție opusă ar fi văzută ca no-transition.
    let transition = true;
    if (EDGE_KINDS.has(event.kind)) {
      const key = stateKey(event.kind, event.subject);
      const state = stateOf(event.kind)!;
      transition = this.lastState.get(key) !== state;
      this.lastState.set(key, state);
    }

    // `seen` se consumă doar când există regulă activă potrivită:
    // disabled/no-rule lasă evenimentul reîncercabil.
    const matching = this.rules.filter(
      (r) => r.kind === event.kind && (r.subject === "*" || r.subject === event.subject),
    );
    if (matching.length === 0) {
      out.suppressed.push({ ruleId: "*", reason: "no-rule" });
      return out;
    }
    const active = matching.filter((r) => r.enabled !== false);
    if (active.length === 0) {
      for (const rule of matching)
        out.suppressed.push({ ruleId: rule.id, reason: "rule-disabled" });
      return out;
    }

    this.seen.add(event.id);

    for (const rule of matching) {
      if (rule.enabled === false) {
        out.suppressed.push({ ruleId: rule.id, reason: "rule-disabled" });
        continue;
      }
      if (!transition) {
        out.suppressed.push({ ruleId: rule.id, reason: "no-transition" });
        continue;
      }
      const st = this.stateFor(rule.id);
      const cooldown = rule.cooldownMs ?? 0;
      // Fail-closed: cooldown invalid (non-number, NaN, infinit, negativ)
      // suprimă cu reason cooldown; constructorul nu aruncă.
      const cooldownInvalid =
        typeof cooldown !== "number" || !Number.isFinite(cooldown) || cooldown < 0;
      if (cooldownInvalid) {
        out.suppressed.push({ ruleId: rule.id, reason: "cooldown" });
        continue;
      }
      if (st.lastFiredAt !== null && now - st.lastFiredAt < cooldown) {
        out.suppressed.push({ ruleId: rule.id, reason: "cooldown" });
        continue;
      }
      const today = dayKey(now);
      const firedToday = st.firedDay === today ? st.firedToday : 0;
      // Fail-closed: maxPerDay invalid sau 0 suprimă cu reason daily-cap.
      const maxPerDay = rule.maxPerDay;
      const maxPerDayInvalid = maxPerDay !== undefined && (
        typeof maxPerDay !== "number" || !Number.isFinite(maxPerDay) || maxPerDay <= 0
      );
      if (maxPerDayInvalid ||
        (maxPerDay !== undefined && firedToday >= maxPerDay)) {
        out.suppressed.push({ ruleId: rule.id, reason: "daily-cap" });
        continue;
      }

      const proposal: TriggerProposal = {
        ruleId: rule.id,
        eventId: event.id,
        kind: event.kind,
        subject: event.subject,
        title: rule.proposalTitle
          .replaceAll("{subject}", event.subject)
          .replaceAll("{detail}", event.detail ?? ""),
        requiresApproval: true,
        firedAt: now,
      };
      st.lastFiredAt = now;
      st.firedDay = today;
      st.firedToday = firedToday + 1;

      if (rule.quietHours && inQuietHours(rule.quietHours, now)) {
        this.deferredQueue.push(proposal);
        out.deferred.push(proposal);
      } else {
        out.proposals.push(proposal);
      }
    }
    return out;
  }

  /** Eliberează propunerile amânate ale căror reguli au ieșit din quiet. */
  flush(now: number): TriggerProposal[] {
    const ready: TriggerProposal[] = [];
    const waiting: TriggerProposal[] = [];
    for (const p of this.deferredQueue) {
      const rule = this.rules.find((r) => r.id === p.ruleId);
      if (!rule?.quietHours || !inQuietHours(rule.quietHours, now)) ready.push(p);
      else waiting.push(p);
    }
    this.deferredQueue = waiting;
    return ready;
  }

  serialize(): TriggerEngineState {
    return {
      seenEventIds: [...this.seen],
      lastState: Object.fromEntries(this.lastState),
      rules: Object.fromEntries(this.ruleState),
      deferred: [...this.deferredQueue],
    };
  }

  static restore(rules: TriggerRule[], state: TriggerEngineState): TriggerEngine {
    // Validare structură: orice formă greșită dă eroare numită, nu TypeError.
    if (typeof state !== "object" || state === null || Array.isArray(state)) {
      throw new Error("stare invalida: obiect așteptat");
    }
    // SAFETY: peste linia urmatoare verificam explicit forma (obiect, non-array,
    // non-null), deci cast-ul e validat runtime inainte de orice acces pe chei.
    const s = state as unknown as Record<string, unknown>;
    const eArray = (v: unknown) => Array.isArray(v);
    const eObiect = (v: unknown) =>
      typeof v === "object" && v !== null && !Array.isArray(v);
    if (!eArray(s.seenEventIds) || !s.seenEventIds.every((x) => typeof x === "string"))
      throw new Error("stare invalida: seenEventIds");
    if (
      !eObiect(s.lastState) ||
      !Object.values(s.lastState as object).every((x) => typeof x === "string")
    )
      throw new Error("stare invalida: lastState");
    if (!eObiect(s.rules)) throw new Error("stare invalida: rules");
    for (const [id, rs] of Object.entries(s.rules as Record<string, unknown>)) {
      if (!eObiect(rs)) throw new Error(`stare invalida: rules.${id}`);
      const r = rs as Record<string, unknown>;
      const okLast = r.lastFiredAt === null || typeof r.lastFiredAt === "number";
      const okDay = r.firedDay === null || typeof r.firedDay === "string";
      if (!okLast || !okDay || typeof r.firedToday !== "number")
        throw new Error(`stare invalida: rules.${id}`);
    }
    if (!eArray(s.deferred) || !s.deferred.every((x) => eObiect(x)))
      throw new Error("stare invalida: deferred");
    const engine = new TriggerEngine(rules);
    engine.seen = new Set(state.seenEventIds);
    engine.lastState = new Map(Object.entries(state.lastState));
    engine.ruleState = new Map(Object.entries(state.rules));
    engine.deferredQueue = [...state.deferred];
    return engine;
  }

  private stateFor(ruleId: string): RuleState {
    let st = this.ruleState.get(ruleId);
    if (!st) {
      st = { lastFiredAt: null, firedDay: null, firedToday: 0 };
      this.ruleState.set(ruleId, st);
    }
    return st;
  }
}
