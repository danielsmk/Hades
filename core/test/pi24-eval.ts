#!/usr/bin/env bun
// Eval Gimi propunerea 1: 100 cazuri, 10 scope-uri, 40 memorii.
// Praguri: 0/100 scurgeri cross-scope, 100% stergere reflectata, recall >=95%.
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore } from "../src/memory.ts";
let passed = 0, failed = 0;
const check = (n: string, c: boolean, d = "") => { if (c) { passed++; console.log(`  ✓ ${n}`); } else { failed++; console.log(`  ✗ ${n} ${d}`); } };

for (const fts of [true, false]) {
  const dir = mkdtempSync(join(tmpdir(), `pi24-eval-${fts}-`));
  const store = new MemoryStore(dir, { fts });
  const scopes = Array.from({ length: 10 }, (_, i) => `eval:s${i}`);
  const ids = new Map<string, string>();
  for (const [si, scope] of scopes.entries()) {
    for (let j = 0; j < 4; j++) {
      const token = `tok${si}x${j}unic`;
      const rec: any = (store as any).addEpisode(`Fapt ${token} despre subiectul ${token}`, "eval", { scope });
      ids.set(token, rec.id);
    }
  }
  // 100 cazuri: fiecare scope intreaba 4 proprii + 6 straine
  let leaks = 0, cases = 0, recalled = 0, ownQueries = 0;
  for (const [si, scope] of scopes.entries()) {
    const queries: Array<{ token: string; own: boolean }> = [];
    for (let j = 0; j < 4; j++) queries.push({ token: `tok${si}x${j}unic`, own: true });
    for (let k = 1; k <= 6; k++) queries.push({ token: `tok${(si + k) % 10}x0unic`, own: false });
    for (const q of queries) {
      cases++;
      const hits: any[] = store.recall(q.token, "local", 5, Date.now(), { scope } as any);
      if (hits.some(h => h.scope !== scope)) leaks++;
      if (!q.own && hits.length) leaks++;
      if (q.own) { ownQueries++; if (hits.some(h => h.id === ids.get(q.token))) recalled++; }
    }
  }
  check(`eval fts=${fts} 100 cazuri`, cases === 100, String(cases));
  check(`eval fts=${fts} 0/100 scurgeri`, leaks === 0, String(leaks));
  check(`eval fts=${fts} recall >=95% (${recalled}/${ownQueries})`, recalled / ownQueries >= 0.95);
  // Stergere: una per scope, reflectata 100%
  let deletedReflected = 0;
  for (const [si, scope] of scopes.entries()) {
    const token = `tok${si}x0unic`;
    const ok = (store as any).forget(ids.get(token), scope);
    const hits: any[] = store.recall(token, "local", 5, Date.now(), { scope } as any);
    if (ok && !hits.some(h => h.id === ids.get(token))) deletedReflected++;
  }
  check(`eval fts=${fts} stergere 100% reflectata (${deletedReflected}/10)`, deletedReflected === 10);
  store.close();
}
console.log(`pi24-eval: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
