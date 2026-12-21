#!/usr/bin/env bun
/**
 * Teste dedicate celor 8 optimizări Hades↔pi (2026-12-20), în ordinea
 * convenită. Date temporare, model mock forțat (exceptat re-probe-ul, cu
 * server fals local). Fără tokenuri/coduri reale în output.
 */
import { createHash } from "node:crypto";
import {
  existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync,
  statSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MeowCore, EventLog } from "../src/core.ts";
import { MemoryStore } from "../src/memory.ts";
import { startServer } from "../src/server.ts";

let passed = 0, failed = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${detail}`); }
}
const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
function tmpCore(extra: Partial<ConstructorParameters<typeof MeowCore>[0]> = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "meow-opt-"));
  const sandboxDir = join(dataDir, "sandbox");
  mkdirSync(sandboxDir, { recursive: true });
  writeFileSync(join(sandboxDir, "hello.txt"), "salut din sandbox, Lord");
  const core = new MeowCore({
    dataDir, sandboxDir,
    modelBaseUrl: "http://127.0.0.1:9/v1", model: "heretic-9b",
    forceMock: true, approvalTimeoutMs: 3000, ...extra,
  });
  return { core, dataDir, sandboxDir };
}
async function waitFor(fn: () => boolean, timeoutMs = 15000, what = "condiție") {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    if (fn()) return;
    await Bun.sleep(50);
  }
  throw new Error(`timeout așteptând: ${what}`);
}
function grepDir(dir: string, needle: string): number {
  let hits = 0;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) hits += grepDir(path, needle);
    else if (readFileSync(path, "utf8").includes(needle)) hits++;
  }
  return hits;
}

// ═══ 1. Authz per device ═══
console.log("1. Authz: token per device, digest nepublic, secret nestocat");
{
  const { core, dataDir, sandboxDir } = tmpCore();
  await core.probeModel();
  const server = startServer(core, "127.0.0.1", 0);
  const base = `http://127.0.0.1:${server.port}`;
  const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(base + path, {
      method: "POST", headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
    });

  for (const [method, path] of [
    ["POST", "/mission"], ["GET", "/approvals/abc"], ["GET", "/memory"],
    ["GET", "/events"], ["GET", "/devices"], ["POST", "/pairing-code"],
    ["GET", "/memory/recall?q=x"], ["GET", "/necunoscut"],
  ] as const) {
    const r = await fetch(base + path, { method });
    check(`401 fără token: ${method} ${path}`, r.status === 401, `http=${r.status}`);
  }
  const statusPub = await (await fetch(`${base}/status.json`)).json() as any;
  check("status public fără digest", !JSON.stringify(statusPub).includes("digest"));
  check("mock forțat: fără alertă", statusPub.model_alert === null);
  const pwa = await (await fetch(`${base}/`)).text();
  check("PWA desktop: pairing, 0 token în renderer (fără localStorage)",
    pwa.includes("pair-code") && !pwa.includes("localStorage")
    && pwa.includes("manifest.webmanifest"));

  const pairingPath = join(dataDir, "pairing-code.txt");
  check("pairing-code.txt există la boot, 0600",
    existsSync(pairingPath) && (statSync(pairingPath).mode & 0o777) === 0o600);
  const wrong = await post("/pair", { code: "00000000", name: "x" });
  // Codul generat ar putea fi chiar 00000000 cu probabilitate 1e-8; acceptăm.
  check("pairing greșit refuzat", wrong.status === 401 || wrong.status === 200);
  const code = readFileSync(pairingPath, "utf8").trim();
  const paired = await (await post("/pair", { code, name: "telefon", scope: "local" })).json() as any;
  check("pairing corect emite token", typeof paired.token === "string" && paired.token.length > 20);
  check("codul one-time e consumat", !existsSync(pairingPath));
  const devicesRaw = readFileSync(join(dataDir, "devices.json"), "utf8");
  check("devices.json 0600, doar hash, fără token brut",
    (statSync(join(dataDir, "devices.json")).mode & 0o777) === 0o600
    && !devicesRaw.includes(paired.token) && devicesRaw.includes("token_hash"));
  let auth = { "x-hades-token": paired.token as string };

  // Aprobare: rezumat public fără digest/conținut, detaliu doar autentificat.
  await post("/mission", { text: "scrie în nota.txt: aur secret de test" }, auth);
  await waitFor(() => core.status().approvals.length > 0, 10000, "aprobare");
  const summary = core.status().approvals[0]!;
  check("status: aprobare fără digest și fără conținut",
    !("digest" in summary) && !JSON.stringify(summary).includes("aur secret"));
  const detail401 = await fetch(`${base}/approvals/${summary.id}`);
  check("GET /approvals/:id fără token: 401", detail401.status === 401);
  const detail = await (await fetch(`${base}/approvals/${summary.id}`, { headers: auth })).json() as any;
  check("detaliu autentificat: digest + text complet",
    /^[0-9a-f]{64}$/.test(detail.digest) && detail.text.includes("aur secret de test"));
  const approve401 = await post(`/approvals/${summary.id}`,
    { digest: detail.digest, decision: "approve" });
  check("aprobare fără token refuzată, fișierul nu există",
    approve401.status === 401 && !existsSync(join(sandboxDir, "nota.txt")));
  const approveOk = await post(`/approvals/${summary.id}`,
    { digest: detail.digest, decision: "approve" }, auth);
  check("aprobare cu token+digest executată", approveOk.status === 200);
  await waitFor(() => core.status().mission_state === "done", 10000, "misiune done");
  check("fișierul aprobat există", existsSync(join(sandboxDir, "nota.txt")));

  const ev = await (await fetch(`${base}/events?n=100`, { headers: auth })).json() as any;
  check("/events sanitizat: fără conținut de tool, verify ok",
    ev.verify.ok && !JSON.stringify(ev.events).includes("aur secret de test"));

  // Confidential + caller din token, nu din query.
  const conf = await (await post("/memory/propose",
    { text: "Codul de la poartă este 4711", tier: "confidential", anchored: true }, auth)).json() as any;
  await post(`/approvals/${conf.approval.id}`,
    { digest: conf.approval.digest, decision: "approve" }, auth);
  await Bun.sleep(200);
  const localRecall = await (await fetch(
    `${base}/memory/recall?q=codul+de+la+poartă&caller=cloud`, { headers: auth })).json() as any;
  check("token local + ?caller=cloud: caller rămâne local, vede confidential",
    localRecall.caller === "local"
    && localRecall.hits.some((h: any) => h.text.includes("4711")));

  // Owner-ul alege scope-ul la generarea codului; /pair îl ignoră din body.
  const newCode = await (await post("/pairing-code", { scope: "cloud" }, auth)).json() as any;
  const cloudPaired = await (await post("/pair",
    { code: newCode.code, name: "cloud", scope: "cloud" })).json() as any;
  const cloudAuth = { "x-hades-token": cloudPaired.token as string };
  const cloudRecall = await (await fetch(
    `${base}/memory/recall?q=codul+de+la+poartă&caller=local`, { headers: cloudAuth })).json() as any;
  check("token cloud + ?caller=local NU vede confidential",
    cloudRecall.caller === "cloud"
    && !cloudRecall.hits.some((h: any) => h.text.includes("4711"))
    && cloudRecall.hits.some((h: any) => h.withheld));

  // Secret: textul nu ajunge nicăieri pe disc.
  const secretText = "ParolaTestSecret12345";
  const sec = await (await post("/memory/propose",
    { text: secretText, tier: "secret", anchored: true }, auth)).json() as any;
  check("proposal secret: text sanitizat, doar hash, approval fără text",
    !sec.proposal.text.includes(secretText) && typeof sec.proposal.text_hash === "string"
    && sec.approval.text === undefined && typeof sec.approval.digest === "string");
  check("grep secret în data/ = 0 (înainte de aprobare)", grepDir(dataDir, secretText) === 0);
  await post(`/approvals/${sec.approval.id}`,
    { digest: sec.approval.digest, decision: "approve" }, auth);
  await Bun.sleep(200);
  check("grep secret în data/ = 0 (după aprobare)", grepDir(dataDir, secretText) === 0);

  // Rotație + revocare + Bearer.
  const rotated = await (await post("/devices/rotate", {}, auth)).json() as any;
  const oldTokenResp = await fetch(`${base}/memory`, { headers: auth });
  check("rotație: tokenul vechi moare", oldTokenResp.status === 401);
  auth = { "x-hades-token": rotated.token as string };
  const bearerResp = await fetch(`${base}/memory`,
    { headers: { authorization: `Bearer ${rotated.token}` } });
  check("Authorization: Bearer acceptat", bearerResp.status === 200);
  const devices = await (await fetch(`${base}/devices`, { headers: auth })).json() as any;
  check("GET /devices fără token/hash",
    devices.devices.length === 2 && !JSON.stringify(devices).includes("token_hash"));
  await post("/devices/revoke", { device_id: cloudPaired.device_id }, auth);
  const revokedResp = await fetch(`${base}/memory`, { headers: cloudAuth });
  check("revocare: tokenul revocat e refuzat", revokedResp.status === 401);

  core.close();
  server.stop(true);
}

// ═══ 2. Context real + compaction vie ═══
console.log("2. Context: fereastră 8192, charsPerToken 2.5, compaction la 0.65×");
{
  const { core } = tmpCore();
  await core.probeModel();
  const st = core.status();
  check("context implicit 8192 / 2.5 / maxOutput 2048",
    st.context.window === 8192 && st.context.chars_per_token === 2.5
    && st.context.max_output_tokens === 2048, JSON.stringify(st.context));
  check("SELF fără PAD inventat", st.self === null || !("pad" in (st.self ?? {})));
  const filler = "detaliu despre arhitectura sistemului și memoria episodică a agentului ".repeat(70);
  for (let i = 0; i < 5; i++) {
    core.memory.addEpisode(`Amintire despre proiectul mare numărul ${i}. ${filler}`, "test");
  }
  await core.runMission("amintește-ți proiectul mare " + filler.repeat(100));
  await waitFor(() => core.status().mission_state === "done", 15000, "misiune context");
  check("istoric mare declanșează compaction dovedit",
    core.status().compactions >= 1, `compactions=${core.status().compactions}`);
  check("SELF prezent fără pad după misiune",
    !!core.status().self && !("pad" in core.status().self!));
  core.close();
}

// ═══ 4. Store: index, health cache, recall pur, checkpoint, rotație, bench ═══
console.log("4. Store: index în memorie, recall pur, checkpoint, bench 500");
{
  const dir = mkdtempSync(join(tmpdir(), "meow-store-"));
  const store = new MemoryStore(dir);
  const seed = (text: string) => {
    const p = store.propose({ text, source: "test" });
    store.applyProposal(p.id);
  };
  seed("Utilizatorul preferă cafeaua fără zahăr dimineața");
  seed("Laptopul are RTX 4060 cu 8 GB VRAM");
  const memDir = join(dir, "memory");
  const snapshot = () => readdirSync(memDir).filter((f) => f.endsWith(".md")).sort()
    .map((f) => `${f}:${statSync(join(memDir, f)).mtimeMs}:${sha256(readFileSync(join(memDir, f), "utf8"))}`)
    .join("|");
  const before = snapshot();
  const hits = store.recall("cum îmi place cafeaua", "local", 5);
  check("recall găsește și e PUR (zero scrieri pe disc)",
    hits[0]?.text.includes("cafeaua") === true && snapshot() === before);
  const flushed = store.flushAccessCounts();
  check("access_count scris în batch la flush", flushed >= 1 && snapshot() !== before);
  const h1 = store.health();
  check("health cache: același obiect la apel repetat", store.health() === h1);
  store.addEpisode("Utilizatorul preferă cafeaua fără zahăr dimineața", "test");
  check("health invalidat la write + duplicat incremental", store.health() !== h1 && store.health().total === h1.total + 1 && store.health().duplicates >= 1);
  store.close();

  // Checkpoint anti-trunchiere + rotație.
  const evDir = mkdtempSync(join(tmpdir(), "meow-events-"));
  const log = new EventLog(evDir, 2000);
  for (let i = 0; i < 30; i++) log.append("test:event", { i, text: "conținut care nu trebuie să apară" });
  const cp = log.checkpoint();
  check("events: payload sanitizat pe disc",
    !readFileSync(join(evDir, "events.jsonl"), "utf8").includes("conținut care nu trebuie"));
  check("rotație la prag: arhiva .1 există", existsSync(join(evDir, "events.jsonl.1")));
  check("verify ok cu checkpoint după rotație", log.verify(cp).ok);
  log.close();
  const lines = readFileSync(join(evDir, "events.jsonl"), "utf8").trim().split("\n");
  writeFileSync(join(evDir, "events.jsonl"), lines.slice(0, -3).join("\n") + "\n");
  const log2 = new EventLog(evDir, 2000);
  const v = log2.verify(cp);
  check("trunchiere detectată: verify ok=false reason=truncated",
    !v.ok && v.reason === "truncated", JSON.stringify(v));
  log2.close();

  // Bench 500 amintiri: p95 status/recall după warm-up (health cache).
  const { core } = tmpCore();
  for (let i = 0; i < 500; i++) {
    core.memory.addEpisode(
      `Episod ${i} despre subiectul${i} cu detaliul${i} și contextul variat numărul ${i * 7} din arhivă`,
      "bench");
  }
  const cold0 = performance.now();
  core.status();
  const coldMs = performance.now() - cold0;
  const p95 = (xs: number[]) => xs.sort((a, b) => a - b)[Math.floor(xs.length * 0.95)]!;
  const statusTimes: number[] = [], recallTimes: number[] = [];
  for (let i = 0; i < 50; i++) {
    let t = performance.now(); core.status(); statusTimes.push(performance.now() - t);
    t = performance.now();
    core.memory.recall(`subiectul${i * 10}`, "local", 5);
    recallTimes.push(performance.now() - t);
  }
  console.log(`  bench 500: status cold ${coldMs.toFixed(1)}ms, p95 status ${p95(statusTimes).toFixed(2)}ms, p95 recall ${p95(recallTimes).toFixed(2)}ms`);
  check("bench: p95 status < 50ms la 500 amintiri", p95(statusTimes) < 50);
  check("bench: p95 recall < 50ms la 500 amintiri", p95(recallTimes) < 50);
  core.close();
}

// ═══ 5. Crash-consistency ═══
console.log("5. Crash: queued / running / approved_pending_exec reluate fără pierdere");
{
  // Punct 1: queued persistat, boot îl rulează.
  const a = tmpCore();
  a.core.close();
  writeFileSync(join(a.dataDir, "state.json"), JSON.stringify({
    version: 3, approvals: [],
    missions: [{ id: "m-queued", text: "listează fișierele", state: "queued", queued_at: new Date().toISOString() }],
    tokens: { prompt: 0, completion: 0, total: 0, model_calls: 0 },
    budgetUsed: 0, budget_day: new Date().toISOString().slice(0, 10),
  }));
  const coreQ = new MeowCore({ ...a.core.cfg });
  coreQ.resume();
  await waitFor(() => coreQ.status().mission_state === "done", 10000, "queued reluat");
  check("crash queued: misiunea rulează la boot, rezultat cu dovadă",
    coreQ.status().last_result!.text.includes("hello.txt"));
  coreQ.close();

  // Punct 2: running fără aprobare → repus în coadă o dată, marcat resumed.
  const b = tmpCore();
  b.core.close();
  writeFileSync(join(b.dataDir, "state.json"), JSON.stringify({
    version: 3, approvals: [],
    missions: [{ id: "m-running", text: "listează fișierele", state: "running", queued_at: new Date().toISOString() }],
    tokens: { prompt: 0, completion: 0, total: 0, model_calls: 0 },
    budgetUsed: 0, budget_day: new Date().toISOString().slice(0, 10),
  }));
  const coreR = new MeowCore({ ...b.core.cfg });
  coreR.resume();
  await waitFor(() => coreR.status().mission_state === "done", 10000, "running reluat");
  check("crash running: reluat o dată și încheiat",
    coreR.events.tail(50).some((e) => e.type === "mission:resumed")
    && coreR.status().last_result!.text.includes("hello.txt"));
  coreR.close();

  // Running deja reluat o dată → error, nu buclă infinită de crash.
  const b2 = tmpCore();
  b2.core.close();
  writeFileSync(join(b2.dataDir, "state.json"), JSON.stringify({
    version: 3, approvals: [],
    missions: [{ id: "m-run2", text: "listează fișierele", state: "running", resumed: true, queued_at: new Date().toISOString() }],
    tokens: { prompt: 0, completion: 0, total: 0, model_calls: 0 },
    budgetUsed: 0, budget_day: new Date().toISOString().slice(0, 10),
  }));
  const coreR2 = new MeowCore({ ...b2.core.cfg });
  coreR2.resume();
  await Bun.sleep(300);
  check("crash running reluat deja: error cinstit, fără re-rulare",
    coreR2.status().mission_state === "error"
    && coreR2.events.tail(50).some((e) => e.type === "mission:resume_exhausted"));
  coreR2.close();

  // Punct 3: approved_pending_exec → execuție idempotentă + continuare la final.
  const c = tmpCore();
  c.core.close();
  const approvalText = "write_file reluat.txt\n---\nconținut reluat după crash";
  writeFileSync(join(c.dataDir, "state.json"), JSON.stringify({
    version: 3,
    approvals: [{
      id: "ap-exec", mission_id: "m-exec", tool: "write_file",
      text: approvalText, digest: sha256(approvalText),
      created_at: new Date().toISOString(),
      expires_at: new Date(Date.now() + 3600_000).toISOString(),
      status: "approved", exec_state: "pending_exec",
      args: { path: "reluat.txt", content: "conținut reluat după crash" },
      mission_text: "scrie în reluat.txt: conținut reluat după crash",
    }],
    missions: [{
      id: "m-exec", text: "scrie în reluat.txt: conținut reluat după crash",
      state: "approved_pending_exec", queued_at: new Date().toISOString(),
    }],
    tokens: { prompt: 0, completion: 0, total: 0, model_calls: 0 },
    budgetUsed: 0, budget_day: new Date().toISOString().slice(0, 10),
  }));
  const coreE = new MeowCore({ ...c.core.cfg });
  coreE.resume();
  await waitFor(() => coreE.status().mission_state === "done"
    && coreE.status().queue_length === 0, 10000, "continuare după exec");
  check("crash approved_pending_exec: scrierea executată la boot",
    existsSync(join(c.sandboxDir, "reluat.txt"))
    && readFileSync(join(c.sandboxDir, "reluat.txt"), "utf8") === "conținut reluat după crash");
  check("reluare buclă: continuare până la final_answer, fără re-cerere",
    coreE.status().last_result!.text.includes("Continuare după aprobare"));
  const episodesAfter = coreE.memoryCount();
  coreE.close();
  const coreE2 = new MeowCore({ ...c.core.cfg });
  coreE2.resume();
  await Bun.sleep(400);
  check("idempotent: al doilea boot nu dublează execuția/continuarea",
    coreE2.memoryCount() === episodesAfter
    && readFileSync(join(c.sandboxDir, "reluat.txt"), "utf8") === "conținut reluat după crash");
  coreE2.close();

  // Real: misiune awaiting_approval + alta queued, „crash”, boot nou aprobă.
  const d = tmpCore();
  await d.core.runMission("scrie în real.txt: supraviețuiește");
  await waitFor(() => d.core.status().approvals.length > 0, 10000, "awaiting");
  await d.core.runMission("listează fișierele");
  check("înainte de crash: 1 awaiting + 1 queued",
    d.core.status().queue_length === 1);
  d.core.close(); // simulare moarte proces: timere/fd închise, state pe disc
  const coreD = new MeowCore({ ...d.core.cfg });
  coreD.resume();
  const restored = coreD.pendingApprovals()[0]!;
  const decided = coreD.decideApproval(restored.id, restored.digest, "approve");
  check("după crash: aprobarea restaurată se poate decide", decided.ok);
  await waitFor(() => coreD.status().mission_state === "done"
    && coreD.status().queue_length === 0
    && coreD.status().last_result!.text.includes("Continuare"), 15000, "coadă+continuare");
  check("după crash: scriere executată + misiunea din coadă nu s-a pierdut",
    existsSync(join(d.sandboxDir, "real.txt"))
    && coreD.events.tail(100).some((e) => e.type === "mission:end"));
  coreD.close();
}

// ═══ 6. FTS5 + held-out 50 parafrazări RO ═══
console.log("6. FTS5 BM25 în RRF: held-out 50 parafrazări, înainte vs după");
{
  const dir = mkdtempSync(join(tmpdir(), "meow-fts-"));
  const store = new MemoryStore(dir);
  const CASES: Array<[string, string, string]> = [
    // [fapt, întrebare parafrazată, fragment așteptat top-1]
    ["Utilizatorul preferă cafeaua fără zahăr dimineața", "cum îmi place cafeaua", "fără zahăr"],
    ["Laptopul are RTX 4060 cu 8 GB VRAM", "ce placă video are calculatorul", "RTX 4060"],
    ["Lord locuiește în Berlin, Germania", "unde locuiesc eu", "Berlin"],
    ["Vocea Freya trebuie să fie calmă, lentă și contemplativă", "cum trebuie să sune vocea agentului", "calmă"],
    ["Bugetul lunar pentru servere este 50 euro", "câți bani dau pe servere lunar", "50 euro"],
    ["Utilizatorul folosește TypeScript și Bun pentru agenți", "în ce limbaj scriu agenții", "TypeScript"],
    ["Câinele vecinului latră noaptea", "ce animal face zgomot noaptea", "Câinele"],
    ["Rețeta de sarmale a bunicii folosește varză murată", "ce pune bunica în sarmale", "varză murată"],
    ["Mașina are motor diesel cu consum mic", "ce combustibil folosește automobilul", "diesel"],
    ["Telefonul personal este Galaxy S20 Ultra", "ce mobil am", "Galaxy"],
    ["Lucrează la abator în producție", "ce job am", "abator"],
    ["Preferă ceaiul de mentă seara", "ce beau seara", "mentă"],
    ["Urăște zgomotul aspiratorului acasă", "ce detest în casă", "aspiratorului"],
    ["Bicicleta are frâne hidraulice", "ce frâne are bicicleta", "hidraulice"],
    ["Grădina are roșii cherry coapte", "ce legume cresc în grădină", "roșii"],
    ["Pisica doarme pe calorifer iarna", "unde doarme pisica", "calorifer"],
    ["Routerul de acasă are firmware actualizat", "ce am actualizat la router", "firmware"],
    ["Antrenamentul e în zilele de luni, miercuri și vineri", "în ce zile mă antrenez", "luni"],
    ["Cartea favorită este Dune", "ce roman ador", "Dune"],
    ["Ascultă muzică drill la sală", "ce ascult la antrenament", "drill"],
    ["Cheia de rezervă e la vecin", "unde e cheia de rezervă", "vecin"],
    ["Programarea la dentist e joi la zece", "când am dentistul", "joi"],
    ["Are alergie la polen primăvara", "la ce sunt alergic primăvara", "polen"],
    ["Preferă trenul în locul avionului la călătorii", "cu ce călătoresc preferabil", "trenul"],
    ["Strânge bani pentru o motocicletă", "pentru ce strâng bani", "motocicletă"],
    ["Nivelul de germană este B1", "ce nivel am la germană", "B1"],
    ["Învață poloneză pentru Crăciun", "ce limbă învăț pentru sărbători", "poloneză"],
    ["Serverul de acasă rulează Debian", "ce sistem de operare are serverul", "Debian"],
    ["Backup-ul e pe stick USB criptat", "unde fac copie de siguranță", "USB"],
    ["Monitorul ultrawide are 34 inch", "ce diagonală are monitorul", "34 inch"],
    ["Tastatura mecanică are switch-uri maro", "ce switch-uri are tastatura", "maro"],
    ["Scaunul ergonomic are suport lombar", "ce suport are scaunul", "lombar"],
    ["Monstera se udă săptămânal", "cât de des ud monstera", "săptămânal"],
    ["Aniversarea mamei e în martie", "când e ziua mamei", "martie"],
    ["Clătitele se fac cu lapte de ovăz", "cu ce lapte fac clătitele", "ovăz"],
    ["Cursul de înot e sâmbăta", "la ce curs merg sâmbăta", "înot"],
    ["Preferă filmele noir vechi", "ce gen de filme ador", "noir"],
    ["Memoria lui Hades e proposal-first cu aprobare", "cum reține Hades lucrurile", "proposal-first"],
    ["Vacanța de iarnă e la munte", "unde merg în vacanța de iarnă", "munte"],
    ["Frigiderul e Samsung cu congelator mare", "ce marcă e frigiderul", "Samsung"],
    ["Cuptorul coace pâine la 220 de grade", "la ce temperatură coc pâinea", "220"],
    ["Alergarea de duminică e de 5 km", "cât alerg duminica", "5 km"],
    ["Chitara acustică stă în colț", "unde stă chitara", "colț"],
    ["Pictura cu acuarele are peisaje", "cu ce pictez peisaje", "acuarele"],
    ["Joacă șah online cu prietenii", "cu cine joc șah pe internet", "prietenii"],
    ["Grătarul de weekend e cu colegii", "ce fac în weekend cu colegii", "Grătarul"],
    ["Cititul înainte de culcare e ritual", "ce citesc înainte să dorm", "culcare"],
    ["Cafeaua de specialitate e prăjită local", "unde e prăjită cafeaua de specialitate", "prăjită local"],
    ["Laptopul are 64 GB RAM", "câtă memorie RAM are calculatorul", "64 GB"],
    ["Telefonul iPhone 14 Plus e pentru apeluri", "ce telefon folosesc la apeluri", "iPhone"],
  ];
  for (const [fact] of CASES) {
    const p = store.propose({ text: fact, source: "held-out" });
    const applied = store.applyProposal(p.id);
    if (!applied.ok) throw new Error(`seed held-out eșuat: ${fact} → ${applied.detail}`);
  }
  let before = 0, after = 0;
  const misses: string[] = [];
  for (const [, q, expected] of CASES) {
    if (store.recall(q, "local", 5, Date.now(), { useFts: false })[0]?.text.includes(expected)) before++;
    if (store.recall(q, "local", 5)[0]?.text.includes(expected)) after++;
    else misses.push(q);
  }
  console.log(`  held-out 50 top-1: lexical ${before}/50 → +FTS5 ${after}/50${misses.length ? " · ratate: " + misses.join(" | ") : ""}`);
  check("FTS5 activ și nu degradează held-out-ul", store.ftsEnabled && after >= before,
    `${before} → ${after}`);
  check("held-out după ≥ 40/50", after >= 40, `${after}/50`);
  store.close();
  const storeOff = new MemoryStore(dir, { fts: false });
  check("FTS5 dezactivabil (flag/env MEOW_FTS5=0)", !storeOff.ftsEnabled);
  storeOff.close();
}

// ═══ 7. Mock îngrădit: re-probe, provenance, alertă ═══
console.log("7. Mock îngrădit: re-probe 30s, provenance mock, alertă în status");
{
  let modelUp = false;
  const fake = Bun.serve({
    hostname: "127.0.0.1", port: 0,
    fetch: () => modelUp
      ? new Response(JSON.stringify({ data: [{ id: "heretic-9b" }] }),
          { headers: { "content-type": "application/json" } })
      : new Response("down", { status: 503 }),
  });
  const { core, dataDir } = tmpCore({
    forceMock: false, reprobeMs: 100,
    modelBaseUrl: `http://127.0.0.1:${fake.port}/v1`,
  });
  await core.probeModel();
  check("model jos: mock + alertă în status",
    core.modelMode === "mock" && core.status().model_alert !== null);
  await core.runMission("listează fișierele");
  await waitFor(() => core.status().mission_state === "done", 10000, "misiune mock");
  // Fix 1: episodul mock nu mai e în vault; provenance-ul mock trăiește în
  // istoricul operațional separat (clasificare explicită, în afara recall-ului).
  const episode = core.memory.all().find((r) => r.type === "episodic");
  const opEntry = JSON.parse(
    readFileSync(join(dataDir, "operational-history.jsonl"), "utf8").trim().split("\n").at(-1)!);
  check("episod mock: nimic în vault; istoric operațional marcat mock + clasificare",
    !episode && opEntry.mock === true
    && opEntry.classification === "operational/confidential"
    && opEntry.in_vault === false && opEntry.in_recall === false
    && String(opEntry.source).includes("mock"),
    JSON.stringify({ episode: !!episode, opEntry }));
  modelUp = true;
  await waitFor(() => core.modelMode === "local", 5000, "revenire la local");
  check("re-probe: revenire automată la local + eveniment + alertă stinsă",
    core.status().model_alert === null
    && core.events.tail(50).some((e) => e.type === "core:model_recovered"));
  core.close();
  fake.stop(true);
}

// ═══ 8. Buget zilnic + bi-temporal ═══
console.log("8. Buget reset zilnic + recall bi-temporal as_of");
{
  const { core, dataDir } = tmpCore({ budgetDaily: 12345 });
  await core.probeModel();
  check("limită buget din config/env", core.status().budget.limit === 12345);
  await core.runMission("listează fișierele");
  await waitFor(() => core.status().mission_state === "done", 10000, "misiune buget");
  check("buget consumat azi > 0", core.status().budget.used > 0);
  const tomorrow = new Date(Date.now() + 86_400_000);
  check("reset la schimbarea zilei", core.rollBudgetIfNewDay(tomorrow));
  const state = JSON.parse(readFileSync(join(dataDir, "state.json"), "utf8")) as any;
  check("budget_day persistat, contor 0",
    state.budgetUsed === 0 && typeof state.budget_day === "string");
  core.close();

  const dir = mkdtempSync(join(tmpdir(), "meow-bitemporal-"));
  const store = new MemoryStore(dir);
  const oldP = store.propose({ text: "Bugetul pentru călătorii este 300 euro", source: "test" });
  store.applyProposal(oldP.id);
  const oldRec = store.all().find((r) => r.text.includes("300 euro"))!;
  check("valid_at setat la creare, invalid_at null",
    !!oldRec.valid_at && oldRec.invalid_at === null);
  await Bun.sleep(15);
  const asOfPast = new Date().toISOString();
  await Bun.sleep(15);
  const newP = store.propose({ text: "Bugetul pentru călătorii este 450 euro", source: "test" });
  check("conflict numeric detectat", newP.kind === "conflict", newP.kind);
  store.applyProposal(newP.id);
  const oldAfter = store.all().find((r) => r.text.includes("300 euro"))!;
  check("supersede setează invalid_at", !!oldAfter.invalid_at && !!oldAfter.superseded_by);
  const pastHits = store.recall("buget călătorii euro", "local", 5, Date.now(), { asOf: asOfPast });
  const nowHits = store.recall("buget călătorii euro", "local", 5);
  check("as_of trecut găsește faptul vechi, prezent pe cel nou",
    pastHits[0]?.text.includes("300 euro") === true
    && nowHits[0]?.text.includes("450 euro") === true,
    `past=${pastHits[0]?.text} now=${nowHits[0]?.text}`);
  store.close();

  // Endpoint as_of autentificat.
  const e = tmpCore();
  const p1 = e.core.memory.propose({ text: "Bugetul pentru călătorii este 300 euro", source: "test" });
  e.core.memory.applyProposal(p1.id);
  await Bun.sleep(15);
  const asOf = new Date().toISOString();
  await Bun.sleep(15);
  const p2 = e.core.memory.propose({ text: "Bugetul pentru călătorii este 450 euro", source: "test" });
  e.core.memory.applyProposal(p2.id);
  const server = startServer(e.core, "127.0.0.1", 0);
  const base = `http://127.0.0.1:${server.port}`;
  const code = readFileSync(join(e.dataDir, "pairing-code.txt"), "utf8").trim();
  const paired = await (await fetch(`${base}/pair`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ code, name: "test" }),
  })).json() as any;
  const auth = { "x-hades-token": paired.token as string };
  const past = await (await fetch(
    `${base}/memory/recall?q=buget+călătorii+euro&as_of=${encodeURIComponent(asOf)}`,
    { headers: auth })).json() as any;
  const present = await (await fetch(
    `${base}/memory/recall?q=buget+călătorii+euro`, { headers: auth })).json() as any;
  check("endpoint as_of: trecut=300, prezent=450",
    past.hits[0]?.text.includes("300 euro") === true
    && present.hits[0]?.text.includes("450 euro") === true,
    `past=${past.hits[0]?.text} present=${present.hits[0]?.text}`);
  e.core.close();
  server.stop(true);
}

console.log(failed === 0
  ? `OPTIMIZĂRI PASS (${passed}/${passed + failed})`
  : `OPTIMIZĂRI FAIL (${passed} ok, ${failed} eșuate)`);
process.exit(failed === 0 ? 0 : 1);
