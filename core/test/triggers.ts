// Trigger-e locale: edge, dedup, cooldown, plafon zilnic, quiet hours,
// proposal-first, stare serializabilă. Timp injectat, determinist.
import { TriggerEngine, inQuietHours, type TriggerRule } from "../src/triggers.ts";

let passed = 0, failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log("  ok", name); }
  else { failed++; console.log("  FAIL", name); }
}

// 2026-12-21 10:00 local
const T10 = new Date(2026, 11, 21, 10, 0, 0).getTime();
const MIN = 60_000;

const rules: TriggerRule[] = [
  { id: "s20-online", kind: "device-online", subject: "S20",
    proposalTitle: "{subject} e online — sincronizez outbox-ul?" },
  { id: "gbrain-down", kind: "service-down", subject: "*",
    proposalTitle: "{subject} a căzut ({detail}) — investighez?",
    cooldownMs: 30 * MIN, maxPerDay: 2 },
  { id: "noapte", kind: "webhook", subject: "mail-nou",
    proposalTitle: "Mail nou — rezumat?",
    quietHours: { startHour: 22, endHour: 7 } },
  { id: "oprita", kind: "file-changed", subject: "status.json",
    proposalTitle: "status schimbat", enabled: false },
];

const e = new TriggerEngine(rules);

// 1. Declanșare de bază, proposal-first
let out = e.evaluate({ id: "ev1", kind: "device-online", subject: "S20" }, T10);
check("online trage o propunere", out.proposals.length === 1);
check("titlu substituit", out.proposals[0]?.title === "S20 e online — sincronizez outbox-ul?");
check("proposal-first: requiresApproval", out.proposals[0]?.requiresApproval === true);

// 2. Edge: aceeași stare confirmată nu re-trage
out = e.evaluate({ id: "ev2", kind: "device-online", subject: "S20" }, T10 + MIN);
check("fără tranziție = suprimat", out.proposals.length === 0
  && out.suppressed[0]?.reason === "no-transition");

// 3. Tranziție reală offline→online trage din nou
e.evaluate({ id: "ev3", kind: "device-offline", subject: "S20" }, T10 + 2 * MIN);
out = e.evaluate({ id: "ev4", kind: "device-online", subject: "S20" }, T10 + 3 * MIN);
check("offline→online trage", out.proposals.length === 1);

// 4. Dedup pe id de eveniment (replay)
out = e.evaluate({ id: "ev4", kind: "device-online", subject: "S20" }, T10 + 4 * MIN);
check("replay dedup-at", out.proposals.length === 0
  && out.suppressed[0]?.reason === "duplicate-event");

// 5. Wildcard + cooldown
out = e.evaluate({ id: "ev5", kind: "service-down", subject: "GBrain :3131", detail: "timeout" }, T10);
check("wildcard service-down trage", out.proposals.length === 1
  && out.proposals[0]?.title.includes("GBrain :3131 a căzut (timeout)"));
e.evaluate({ id: "ev6", kind: "service-up", subject: "GBrain :3131" }, T10 + 5 * MIN);
out = e.evaluate({ id: "ev7", kind: "service-down", subject: "GBrain :3131" }, T10 + 10 * MIN);
check("cooldown suprimă", out.proposals.length === 0
  && out.suppressed[0]?.reason === "cooldown");

// 6. Plafon zilnic: după cooldown, a 2-a trece, a 3-a e plafonată
e.evaluate({ id: "ev8", kind: "service-up", subject: "GBrain :3131" }, T10 + 31 * MIN);
out = e.evaluate({ id: "ev9", kind: "service-down", subject: "GBrain :3131" }, T10 + 32 * MIN);
check("a 2-a după cooldown trece", out.proposals.length === 1);
e.evaluate({ id: "ev10", kind: "service-up", subject: "GBrain :3131" }, T10 + 63 * MIN);
out = e.evaluate({ id: "ev11", kind: "service-down", subject: "GBrain :3131" }, T10 + 64 * MIN);
check("plafon zilnic suprimă", out.proposals.length === 0
  && out.suppressed[0]?.reason === "daily-cap");

// 7. Quiet hours peste miezul nopții: amână, nu pierde
const T23 = new Date(2026, 11, 21, 23, 0, 0).getTime();
out = e.evaluate({ id: "ev12", kind: "webhook", subject: "mail-nou" }, T23);
check("quiet: amânat, nu livrat", out.proposals.length === 0 && out.deferred.length === 1);
check("flush în quiet = gol", e.flush(T23 + 60 * MIN).length === 0);
const T08 = new Date(2026, 11, 22, 8, 0, 0).getTime();
const flushed = e.flush(T08);
check("flush după quiet livrează", flushed.length === 1 && flushed[0]?.ruleId === "noapte");
check("flush repetat = gol", e.flush(T08).length === 0);

// 8. inQuietHours: ferestre normale și peste miezul nopții
check("quiet 22-7 la 23", inQuietHours({ startHour: 22, endHour: 7 }, T23));
check("quiet 22-7 la 10 nu", !inQuietHours({ startHour: 22, endHour: 7 }, T10));
check("quiet 9-17 la 10", inQuietHours({ startHour: 9, endHour: 17 }, T10));
check("quiet gol start=end", !inQuietHours({ startHour: 7, endHour: 7 }, T10));

// 9. Regulă dezactivată + eveniment fără regulă
out = e.evaluate({ id: "ev13", kind: "file-changed", subject: "status.json" }, T10);
check("regulă dezactivată suprimată", out.suppressed[0]?.reason === "rule-disabled");
out = e.evaluate({ id: "ev14", kind: "webhook", subject: "necunoscut" }, T10);
check("fără regulă suprimat", out.suppressed[0]?.reason === "no-rule");

// 10. Serializare: restart fără re-tragere
const restored = TriggerEngine.restore(rules, JSON.parse(JSON.stringify(e.serialize())));
out = restored.evaluate({ id: "ev1", kind: "device-online", subject: "S20" }, T10 + 90 * MIN);
check("după restore replay tot dedup-at", out.suppressed[0]?.reason === "duplicate-event");
out = restored.evaluate({ id: "ev15", kind: "device-online", subject: "S20" }, T10 + 91 * MIN);
check("după restore starea edge păstrată", out.suppressed[0]?.reason === "no-transition");

// 11. Reguli duplicate respinse la construcție
let threw = false;
try { new TriggerEngine([rules[0]!, rules[0]!]); } catch { threw = true; }
check("id duplicat respins", threw);

console.log(`triggers: ${passed}/${passed + failed}`);
if (failed) process.exit(1);
