#!/usr/bin/env bun
import { existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore } from "../src/memory.ts";
let passed = 0, failed = 0;
const check = (n: string, c: boolean, d = "") => { if (c) { passed++; console.log(`  ✓ ${n}`); } else { failed++; console.log(`  ✗ ${n} ${d}`); } };
const seed = (dir: string, id: string, scopeLine: string, text: string, extra = "") => {
  const mem = join(dir, "memory"); mkdirSync(mem, { recursive: true });
  writeFileSync(join(mem, `${id}.md`),
`---
id: ${id}
type: fact
confidence: 0.9
source: seed-test
${scopeLine}tier: internal
veracity: likely_true
created_at: 2026-12-21T00:00:00.000Z
updated_at: 2026-12-21T00:00:00.000Z
valid_at: 2026-12-21T00:00:00.000Z
invalid_at: 
valid_until: 
superseded_by: 
access_count: 0
pinned: false
anchored: false
alpha: 1
beta: 1
corroboration_count: 0
version: 1
${extra}---

${text}
`);
};

// 1+2 scope validat, quarantine rezervat, provenance persistat
{
  const dir = mkdtempSync(join(tmpdir(), "pi24-scope-"));
  const store = new MemoryStore(dir, { fts: false });
  const p: any = store.propose({ text: "Fapt scoped despre zambile mov", scope: "project:hades", source: "test-pi24" } as any);
  check("1 proposal scope", p.scope === "project:hades", String(p.scope));
  let threw = false; try { store.propose({ text: "x y z", scope: "Scope Invalid!" } as any); } catch { threw = true; }
  check("1 scope invalid throw", threw);
  threw = false; try { store.propose({ text: "x y z", scope: "quarantine" } as any); } catch { threw = true; }
  check("1 quarantine rezervat throw", threw);
  const applied = store.applyProposal(p.id);
  check("8 apply ok", applied.ok, applied.detail);
  const rec: any = store.all().find((r: any) => r.text.includes("zambile"));
  check("2 record scope+source", rec?.scope === "project:hades" && rec?.source === "test-pi24", JSON.stringify(rec));
  const raw = readFileSync(join(dir, "memory", rec.file), "utf8");
  check("2 frontmatter scope", raw.includes("scope: project:hades"));
  const manifest = JSON.parse(readFileSync(join(dir, "memory", "manifest.json"), "utf8"));
  check("2 manifest scope", manifest.records.some((r: any) => r.id === rec.id && r.scope === "project:hades"));
  // 4 recall default = global doar; scope exact gaseste; allowlist
  check("4 default nu vede scoped", store.recall("zambile mov").length === 0);
  const hits: any[] = store.recall("zambile mov", "local", 5, Date.now(), { scope: "project:hades" } as any);
  check("4 recall scope exact + hit.scope", hits.length === 1 && hits[0].scope === "project:hades", JSON.stringify(hits));
  check("4 scopes allowlist", (store.recall("zambile mov", "local", 5, Date.now(), { scopes: ["global", "project:hades"] } as any) as any[]).length === 1);
  check("4 scopes [] = []", (store.recall("zambile mov", "local", 5, Date.now(), { scopes: [] } as any) as any[]).length === 0);
  check("4 scopes invalid = []", (store.recall("zambile mov", "local", 5, Date.now(), { scopes: ["project:hades", "BAD SCOPE"] } as any) as any[]).length === 0);
  check("4 scope invalid = []", (store.recall("zambile mov", "local", 5, Date.now(), { scope: "BAD SCOPE" } as any) as any[]).length === 0);
  check("4 all(scope) filtrat", (store as any).all("project:hades").length === 1 && (store as any).all("global").length === 0);
  check("4 proposals(scope) filtrat", (store as any).proposals("project:hades").length >= 1 && (store as any).proposals("global").length === 0);
  store.close();
}

// 3 dedup doar in acelasi scope
{
  const dir = mkdtempSync(join(tmpdir(), "pi24-dedup-"));
  const store = new MemoryStore(dir, { fts: false });
  const p1: any = store.propose({ text: "Lord bea ceai de tei seara", scope: "agent:a" } as any);
  store.applyProposal(p1.id);
  const p2: any = store.propose({ text: "Lord bea ceai de tei seara", scope: "agent:b" } as any);
  check("3 cross-scope nu e merge, fara target", p2.kind === "new" && p2.target_id === null, JSON.stringify(p2));
  const p3: any = store.propose({ text: "Lord bea ceai de tei seara", scope: "agent:a" } as any);
  check("3 same-scope merge", p3.kind === "merge" && p3.target_id !== null, JSON.stringify(p3));
  store.close();
}

// 1 legacy fara scope = global; scope invalid pe disc = quarantine invizibil
{
  const dir = mkdtempSync(join(tmpdir(), "pi24-legacy-"));
  seed(dir, "legacy1", "", "Fapt legacy despre castane coapte");
  seed(dir, "bad1", "scope: BAD SCOPE!\n", "Fapt carantina despre castane coapte");
  const store = new MemoryStore(dir, { fts: false });
  const byId = new Map(store.all().map((r: any) => [r.id, r.scope]));
  check("1 legacy = global", byId.get("legacy1") === "global", String(byId.get("legacy1")));
  check("1 invalid pe disc = quarantine", byId.get("bad1") === "quarantine", String(byId.get("bad1")));
  const hits = store.recall("castane coapte");
  check("1 quarantine invizibil default", hits.length === 1 && hits[0]!.id === "legacy1", JSON.stringify(hits.map(h => h.id)));
  check("1 quarantine nerequestabil", (store.recall("castane coapte", "local", 5, Date.now(), { scope: "quarantine" } as any) as any[]).length === 0);
  store.close();
}

// 6+7 forget: scope gresit nu sterge; corect sterge fizic + scrub proposals + reload absent
{
  const dir = mkdtempSync(join(tmpdir(), "pi24-forget-"));
  const store = new MemoryStore(dir, { fts: true });
  const secretText = "Parola de test zqxw uitata complet";
  const p: any = store.propose({ text: secretText, scope: "project:hades" } as any);
  store.applyProposal(p.id);
  const rec: any = store.all().find((r: any) => r.text === secretText);
  writeFileSync(join(dir, "memory", rec.file + ".bak"), secretText);
  const pPending: any = store.propose({ text: secretText, scope: "project:hades" } as any);
  check("7 pending merge pe tinta", pPending.kind === "merge" && pPending.target_id === rec.id);
  check("6 forget scope gresit = false", (store as any).forget(rec.id, "agent:altul") === false);
  check("6 record intact dupa scope gresit", store.all().some((r: any) => r.id === rec.id));
  check("6 forget scope corect = true", (store as any).forget(rec.id, "project:hades") === true);
  check("6 fisier+.bak sterse", !existsSync(join(dir, "memory", rec.file)) && !existsSync(join(dir, "memory", rec.file + ".bak")));
  check("7 recall dupa forget absent", (store.recall("zqxw uitata", "local", 5, Date.now(), { scope: "project:hades" } as any) as any[]).length === 0);
  const after: any = (store as any).proposals().find((x: any) => x.id === pPending.id);
  check("7 pending respins + text scrubbed", after.status === "rejected" && after.text === "" && typeof after.text_hash === "string", JSON.stringify(after));
  store.close();
  const store2 = new MemoryStore(dir, { fts: true });
  check("7 reload absent", !store2.all().some((r: any) => r.id === rec.id));
  store2.close();
  const memDir = join(dir, "memory");
  const onDisk = readdirSync(memDir).filter(f => !f.endsWith(".db") && !f.endsWith("-wal") && !f.endsWith("-shm"))
    .map(f => { try { return readFileSync(join(memDir, f), "utf8"); } catch { return ""; } }).join("\n");
  check("7 text uitat absent de pe disc (vault/proposals/ledger/manifest)", !onDisk.includes("zqxw"), "");
}

// 8 guard apply: propunere alterata cu scope diferit de target = refuz
{
  const dir = mkdtempSync(join(tmpdir(), "pi24-guard-"));
  const store = new MemoryStore(dir, { fts: false });
  const p1: any = store.propose({ text: "Fapt tinta despre nuferi albi", scope: "agent:a" } as any);
  store.applyProposal(p1.id);
  const p2: any = store.propose({ text: "Fapt tinta despre nuferi albi", scope: "agent:a" } as any);
  store.close();
  const pPath = join(dir, "memory", "proposals.json");
  const list = JSON.parse(readFileSync(pPath, "utf8"));
  list.find((x: any) => x.id === p2.id).scope = "agent:b";
  writeFileSync(pPath, JSON.stringify(list));
  const store2 = new MemoryStore(dir, { fts: false });
  const res = store2.applyProposal(p2.id);
  check("8 apply scope mismatch refuzat", res.ok === false, JSON.stringify(res));
  store2.close();
}

// 5 FTS cu scope: multe hituri straine nu taie candidatul in-scope
{
  const dir = mkdtempSync(join(tmpdir(), "pi24-fts-"));
  const store = new MemoryStore(dir, { fts: true });
  for (let i = 0; i < 60; i++) {
    const r: any = (store as any).addEpisode(`kwunic fapt strain numarul ${i} despre kwunic`, "test", { scope: `agent:s${i % 10}` });
    void r;
  }
  (store as any).addEpisode("kwunic fapt propriu cautat", "test", { scope: "project:hades" });
  const hits: any[] = store.recall("kwunic propriu", "local", 5, Date.now(), { scope: "project:hades" } as any);
  check("5 FTS scope gaseste propriul", hits.some(h => h.text.includes("propriu")), JSON.stringify(hits.map(h => h.text)));
  check("5 FTS fara scurgeri", hits.every(h => h.scope === "project:hades"));
  store.close();
}

console.log(`pi24-scope: ${passed} passed, ${failed} failed`);
if (failed) process.exit(1);
