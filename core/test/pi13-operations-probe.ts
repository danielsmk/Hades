import { OperationLedger } from "../src/operations.ts";
import { ProbeRegistry } from "../src/probe-registry.ts";
import { verifica, egal, raport } from "./harness.ts";

// 5. restore validează kind/state/payload_hash/deliveries (fail-closed, skip)
const hash = "a".repeat(64);
const valid = { operation_id: "op1", kind: "mission", ref_id: "ref1", payload_hash: hash,
  state: "done", created_at: "2026-12-21T00:00:00Z", updated_at: "2026-12-21T00:00:00Z", deliveries: 1 };
const led = new OperationLedger();
led.restore([
  valid,
  { ...valid, operation_id: "bad-state", state: "garbage" },
  { ...valid, operation_id: "bad-kind", kind: "altul" },
  { ...valid, operation_id: "bad-hash", payload_hash: "xyz" },
  { ...valid, operation_id: "bad-deliv", deliveries: -1 },
  { ...valid, operation_id: "bad-deliv2", deliveries: 1.5 },
]);
egal(led.all().length, 1, "doar înregistrarea validă restaurată");

// 6. get pe ref_id ambiguu = null; unic/direct merg
const led2 = new OperationLedger();
led2.claim({ operation_id: "op-a", kind: "mission", ref_id: "legacy1", payload_hash: hash, state: "queued" });
led2.claim({ operation_id: "op-b", kind: "mission", ref_id: "legacy1", payload_hash: hash, state: "queued" });
egal(led2.get("legacy1"), null, "ref_id ambiguu = null (fail-closed)");
egal(led2.get("op-a")!.operation_id, "op-a", "operation_id direct merge");
const led3 = new OperationLedger();
led3.claim({ operation_id: "op-c", kind: "mission", ref_id: "unic1", payload_hash: hash, state: "queued" });
egal(led3.get("unic1")!.operation_id, "op-c", "ref_id unic merge");

// 4'. probe-registry deserialize: dovadă goală / fereastră infinită nu dovedesc
const now = 1_700_000_000_000;
const reg = ProbeRegistry.deserialize(JSON.stringify([
  { cap: { id: "gol", label: "Gol", claim: "x", freshWindowMs: 86_400_000 },
    history: [{ outcome: "pass", evidence: "  ", source: "", at: now }] },
  { cap: { id: "infinit", label: "Infinit", claim: "y", freshWindowMs: 1e12 },
    history: [{ outcome: "pass", evidence: "e", source: "s", at: now }] },
  { cap: { id: "bun", label: "Bun", claim: "z", freshWindowMs: 86_400_000 },
    history: [{ outcome: "pass", evidence: "e", source: "s", at: now }] },
]));
egal(reg.canClaim("gol", now), false, "pass cu dovadă goală din deserialize nu dovedește");
egal(reg.canClaim("infinit", now + 31 * 86_400_000), false, "freshWindowMs uriaș plafonat: stale la 31 zile");
egal(reg.canClaim("bun", now), true, "dovada validă restaurată încă dovedește");
raport("pi13-operations-probe");
