#!/usr/bin/env bun
/** Patch 10 — grup memory: 5 as_of invalid fail-closed (nu prezent). */
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore } from "../src/memory.ts";

let passed = 0, failed = 0;
const check = (name: string, cond: boolean, detail = "") => {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${detail}`); }
};

const store = new MemoryStore(mkdtempSync(join(tmpdir(), "pi10-mem-")));
const p = store.propose({ text: "Cafeaua se bea fără zahăr dimineața", type: "preference", source: "lord" });
store.applyProposal(p.id);

check("5 recall normal găsește faptul",
  store.recall("cafea zahăr", "local", 5).length > 0);
check("5 as_of invalid = zero rezultate (fail-closed)",
  store.recall("cafea zahăr", "local", 5, Date.now(), { asOf: "nu-e-o-data" }).length === 0);
check("5 as_of gol = zero rezultate",
  store.recall("cafea zahăr", "local", 5, Date.now(), { asOf: "" }).length === 0);
check("5 as_of valid în viitor găsește faptul",
  store.recall("cafea zahăr", "local", 5, Date.now(),
    { asOf: new Date(Date.now() + 60_000).toISOString() }).length > 0);
check("5 as_of valid în trecut îndepărtat = zero",
  store.recall("cafea zahăr", "local", 5, Date.now(),
    { asOf: "2000-01-01T00:00:00.000Z" }).length === 0);

console.log(`pi10-memory: ${passed} trecute, ${failed} picate`);
process.exit(failed ? 1 : 0);
