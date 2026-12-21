#!/usr/bin/env bun
/**
 * Fix 1 (audit Gimi, critic): episodul de misiune nu mai ocolește
 * proposal-first. Canar unic în tool output + rezultat (mock citește un
 * fișier din sandbox): dovada e 0 înregistrări noi în vault înainte de
 * aprobare, recall cloud/local fără canar, istoric operațional separat
 * (clasificare explicită) care NU e în recall. Faptele euristice din textul
 * misiunii rămân propuneri prin gate și intră în vault doar după aprobare.
 */
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MeowCore } from "../src/core.ts";

let passed = 0, failed = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${detail}`); }
}

const dataDir = mkdtempSync(join(tmpdir(), "meow-fix1-"));
const sandboxDir = join(dataDir, "sandbox");
mkdirSync(sandboxDir, { recursive: true });
const CANARY = `CANAR-FIX1-${Math.random().toString(36).slice(2, 10).toUpperCase()}`;
writeFileSync(join(sandboxDir, "canar.txt"), `conținut cu ${CANARY} în tool output`);

const core = new MeowCore({
  dataDir, sandboxDir,
  modelBaseUrl: "http://127.0.0.1:9/v1", model: "heretic-9b",
  forceMock: true, approvalTimeoutMs: 2500,
});
await core.probeModel();

// Un fapt aprobat preexistent: recall-ul trebuie să meargă pentru el,
// ca absența canarului să nu fie „recall stricat".
const seed = core.memory.propose({ text: "Utilizatorul preferă cafeaua fără zahăr", source: "test" });
core.memory.applyProposal(seed.id);
const vaultBefore = core.memory.all().length;

async function missionDone(text: string) {
  await core.runMission(text);
  const t0 = Date.now();
  while (Date.now() - t0 < 15000) {
    const s = core.status();
    if (s.mission_state === "done" || s.mission_state === "error") return s;
    await Bun.sleep(50);
  }
  throw new Error("misiunea nu s-a încheiat la timp");
}

// Misiune al cărei tool output + rezultat conțin canarul.
const s = await missionDone("citește canar.txt");
check("premisa: rezultatul misiunii conține canarul (tool output)",
  s.last_result!.text.includes(CANARY), s.last_result!.text.slice(0, 200));

check("vault: 0 înregistrări noi înainte de aprobare",
  core.memory.all().length === vaultBefore,
  `${vaultBefore} -> ${core.memory.all().length}`);
check("vault: niciun record cu canarul, niciun episod de misiune",
  !core.memory.all().some((r) => r.text.includes(CANARY))
  && !core.memory.all().some((r) => r.type === "episodic"));

// Grep pe tot vault-ul de pe disc (records + proposals + ledger + manifest)
// și pe indexul FTS derivat: canarul nu trebuie să existe nicăieri acolo.
function grepDir(dir: string, needle: string): number {
  let hits = 0;
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (!statSync(path).isFile()) hits += grepDir(path, needle);
    else if (readFileSync(path, "utf8").includes(needle)) hits++;
  }
  return hits;
}
check("vault pe disc (memory/): grep canar = 0",
  grepDir(join(dataDir, "memory"), CANARY) === 0);
check("index FTS derivat: grep canar = 0",
  !existsSync(join(dataDir, "memory-fts.db"))
  || !readFileSync(join(dataDir, "memory-fts.db"), "utf8").includes(CANARY));

const cloudHits = core.memory.recall(CANARY, "cloud", 5);
const localHits = core.memory.recall(CANARY, "local", 5);
check("recall cloud: canarul nu e găsit",
  !cloudHits.some((h) => h.text.includes(CANARY)), JSON.stringify(cloudHits));
check("recall local: canarul nu e găsit (istoricul operațional nu e în recall)",
  !localHits.some((h) => h.text.includes(CANARY)), JSON.stringify(localHits));
check("recall: faptul aprobat rămâne regăsibil (control pozitiv)",
  core.memory.recall("cum îmi place cafeaua", "cloud", 5)
    .some((h) => h.text.includes("cafeaua fără zahăr")));

check("propuneri/aprobări: canarul din tool output nu ajunge în approval text",
  !core.memory.proposals().some((p) => p.text.includes(CANARY))
  && !core.pendingApprovals().some((a) => a.text.includes(CANARY)));

// Istoricul operațional: separat, clasificat, cu canarul (e istoric, nu memorie).
const opPath = join(dataDir, "operational-history.jsonl");
check("istoric operațional: fișier separat în dataDir, în afara vault-ului",
  existsSync(opPath) && !opPath.startsWith(join(dataDir, "memory")));
const opRaw = readFileSync(opPath, "utf8");
const opEntry = JSON.parse(opRaw.trim().split("\n").at(-1)!);
check("istoric operațional: conține misiunea/rezultatul/tool output cu canarul",
  opRaw.includes(CANARY)
  && opEntry.result.includes(CANARY)
  && opEntry.tools.some((t: any) => t.output.includes(CANARY)));
check("istoric operațional: clasificare explicită, în afara vault/recall, mock marcat",
  opEntry.classification === "operational/confidential"
  && opEntry.in_vault === false && opEntry.in_recall === false
  && opEntry.mock === true);
check("istoric operațional: permisiuni 0600",
  (statSync(opPath).mode & 0o777) === 0o600,
  (statSync(opPath).mode & 0o777).toString(8));

// Fapt euristic din textul misiunii: propunere prin gate, nu scriere directă.
await missionDone("ține minte că prefer ceaiul de mentă seara");
const approval = core.pendingApprovals().find((a) => a.tool === "memory_proposal");
check("euristică: faptul e propunere în așteptare, nu în vault",
  !!approval
  && core.memory.all().length === vaultBefore
  && !core.memory.recall("ceaiul de mentă", "local", 5)
    .some((h) => h.text.includes("mentă")));
const decided = core.decideApproval(approval!.id, approval!.digest, "approve");
await Bun.sleep(200);
check("euristică: după aprobare prin gate, faptul intră în vault + recall",
  decided.ok
  && core.memory.all().length === vaultBefore + 1
  && core.memory.recall("ceaiul de mentă", "cloud", 5)
    .some((h) => h.text.includes("mentă")));

core.close();
console.log(failed === 0
  ? `FIX1-EPISODE PASS (${passed}/${passed + failed})`
  : `FIX1-EPISODE FAIL (${passed} ok, ${failed} eșuate)`);
process.exit(failed === 0 ? 0 : 1);
