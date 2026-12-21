import assert from "./assert-shim.ts";
import { ProbeRegistry } from "../src/probe-registry.ts";
import { FeaturesStore } from "../src/features.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
let n = 0; const check = (name: string, cond: boolean, extra = "") => { n++; assert.ok(cond, `${name} ${extra}`); console.log(`ok ${n} - ${name}`); };
const arunca = (fn: () => unknown) => { try { fn(); return ""; } catch (e) { return e instanceof Error ? e.message : String(e); } };

// 9 probe register validat
const reg = new ProbeRegistry();
for (const [nume, cap] of [
  ["id gol", { id: " ", label: "L", claim: "C" }],
  ["label gol", { id: "x", label: "", claim: "C" }],
  ["claim gol", { id: "x", label: "L", claim: "  " }],
  ["fresh negativ", { id: "x", label: "L", claim: "C", freshWindowMs: -1 }],
  ["fresh NaN", { id: "x", label: "L", claim: "C", freshWindowMs: NaN }],
] as any[]) check(`register ${nume} arunca numit`, /register|capacitate|invalid/i.test(arunca(() => reg.register(cap))));
check("nimic inregistrat dupa refuzuri", reg.status("x", 1000) === null);
reg.register({ id: "x", label: "L", claim: "C", freshWindowMs: 10000 });
check("record pass", reg.record("x", { outcome: "pass", evidence: "rulata", source: "test", at: 1000 }) === true);
check("re-register invalid arunca", arunca(() => reg.register({ id: "x", label: "", claim: "C" })).length > 0);
check("re-register invalid nu suprascrie (label+istoric pastrate)", reg.status("x", 2000)?.label === "L" && reg.canClaim("x", 2000) === true);
reg.register({ id: "x", label: "L2", claim: "C2", freshWindowMs: 10000 });
check("re-register valid pastreaza istoricul", reg.status("x", 2000)?.label === "L2" && reg.canClaim("x", 2000) === true);

// 10 addGoal titlu gol
const store = new FeaturesStore(mkdtempSync(join(tmpdir(), "pi16-features-")));
for (const t of ["", "   ", "\n\t"]) check(`addGoal ${JSON.stringify(t)} arunca numit`, /goal|titlu/i.test(arunca(() => store.addGoal(t))));
check("niciun goal salvat dupa refuzuri", store.goals().length === 0);
const g = store.addGoal("  Obiectiv real  ");
check("addGoal valid trim-uit", g.title === "Obiectiv real" && store.goals().length === 1, g.title);
console.log(`pi16-probe-features: ${n}/${n}`);
