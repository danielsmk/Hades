import type { TriggerEngine, TriggerEvent, TriggerProposal } from "./triggers.ts";
import type { ProbeRegistry, CapabilityStatus, ProbeState } from "./probe-registry.ts";

export interface GatedProposal extends TriggerProposal {
  blockedByProbe: boolean;
  probeState: ProbeState | "unknown";
}

export interface TriggerProbeOutcome {
  proposals: GatedProposal[];
  deferred: GatedProposal[];
  suppressed: { ruleId: string; reason: string }[];
  probe: CapabilityStatus | null;
  canClaim: boolean;
}

export function evaluateWithProbe(
  engine: TriggerEngine,
  registry: ProbeRegistry,
  probeId: string,
  event: TriggerEvent,
  now: number,
): TriggerProbeOutcome {
  // evaluarea motorului rămâne neschimbată
  const outcome = engine.evaluate(event, now);

  // starea probei; probă absentă => "unknown" (fail-closed)
  const probe: CapabilityStatus | null = registry.status(probeId, now) ?? null;
  const canClaim = registry.canClaim(probeId, now);
  const probeState: ProbeState | "unknown" = probe?.state ?? "unknown";

  // proba necunoscută/never-proven/stale/failing blochează, dar nu șterge propunerea
  const blockedByProbe = !canClaim;

  const gate = (proposal: TriggerProposal): GatedProposal => ({
    ...proposal,
    blockedByProbe,
    probeState,
  });

  // amânatele primesc același marcaj ca propunerile: poarta de probă
  // se aplică și lor, altfel flush() le-ar elibera nemarcate.
  const proposals: GatedProposal[] = outcome.proposals.map(gate);
  const deferred: GatedProposal[] = outcome.deferred.map(gate);

  return {
    proposals,
    deferred,
    suppressed: outcome.suppressed,
    probe,
    canClaim,
  };
}
