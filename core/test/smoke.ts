#!/usr/bin/env bun
/** Smoke meow-core MVP: cap-coadă prin HTTP, model mock forțat, date temporare. */
import { chmodSync, closeSync, existsSync, linkSync, mkdirSync, mkdtempSync, readFileSync, renameSync, statSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MeowCore } from "../src/core.ts";
import { startServer } from "../src/server.ts";

const dataDir = mkdtempSync(join(tmpdir(), "meow-core-test-"));
const sandboxDir = join(dataDir, "sandbox");
mkdirSync(sandboxDir, { recursive: true });
writeFileSync(join(sandboxDir, "hello.txt"), "salut din sandbox, Lord");

const core = new MeowCore({
  dataDir, sandboxDir,
  modelBaseUrl: "http://127.0.0.1:9/v1", model: "heretic-9b",
  forceMock: true, approvalTimeoutMs: 2500,
});
await core.probeModel();
const server = startServer(core, "127.0.0.1", 0);
const base = `http://127.0.0.1:${server.port}`;
// Pairing: codul one-time din dataDir → token de device pentru toate rutele.
const pairCode = readFileSync(join(dataDir, "pairing-code.txt"), "utf8").trim();
const pairResp = await fetch(`${base}/pair`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ code: pairCode, name: "smoke", scope: "local" }),
});
const pairBody = (await pairResp.json()) as any;
const auth = { "x-hades-token": pairBody.token as string };

let passed = 0, failed = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${detail}`); }
}
// Status complet autentificat (/status); /status.json e public-safe, fără conținut.
async function status() { return (await (await fetch(`${base}/status`, { headers: auth })).json()) as any; }
async function mission(text: string) {
  const r = await fetch(`${base}/mission`, {
    method: "POST", headers: { "content-type": "application/json", ...auth },
    body: JSON.stringify({ text }),
  });
  return { http: r.status, body: (await r.json()) as any };
}
async function waitDone(timeoutMs = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    const s = await status();
    if (s.mission_state === "done" || s.mission_state === "error") return s;
    await Bun.sleep(100);
  }
  throw new Error("misiunea nu s-a încheiat la timp");
}
async function waitApproval() {
  const t0 = Date.now();
  while (Date.now() - t0 < 10000) {
    const s = await status();
    if (s.approvals.length) {
      // Statusul autentificat are rezumatul; detaliul+digestul vin per aprobare.
      const r = await fetch(`${base}/approvals/${s.approvals[0].id}`, { headers: auth });
      return (await r.json()) as any;
    }
    await Bun.sleep(100);
  }
  throw new Error("nicio aprobare în așteptare");
}

console.log("meow-core smoke (mock forțat, date temporare)");

// 1. status inițial compatibil Hades app
let s = await status();
check("status: agent Hades + model_mode mock", s.agent === "Hades" && s.model_mode === "mock");
check("status: loop_state prezent", typeof s.loop_state === "string" && s.loop_state.length > 0);

// 2. misiune read-only cu dovadă
await mission("citește hello.txt");
s = await waitDone();
check("read-only: rezultat conține conținutul real", s.last_result.text.includes("salut din sandbox"), s.last_result.text);
check("read-only: loop_state DONE", s.loop_state === "DONE", s.loop_state);
check("tokeni cumulați > 0 și apeluri model ≥ 2", s.tokens.total > 0 && s.tokens.model_calls >= 2,
  JSON.stringify(s.tokens));
check("SELF prezent în status", !!s.self && typeof s.self.surprisal === "number");
// Fix 1: episodul NU mai intră direct în vault (proposal-first); istoricul
// operațional e separat, în afara memoriei/recall-ului.
check("episod: 0 înregistrări noi în vault fără aprobare", s.brain.facts === 0, `facts=${s.brain.facts}`);
const opHistory = readFileSync(join(dataDir, "operational-history.jsonl"), "utf8");
check("istoric operațional separat, cu misiunea + clasificare explicită",
  opHistory.includes("salut din sandbox")
  && opHistory.includes('"classification":"operational/confidential"'));

// 3. recall NU regăsește episodul neaprobat (nu e în memorie)
await mission("ce ai făcut? amintește-ți ultima misiune");
s = await waitDone();
check("recall: episodul operațional nu e regăsit", !/salut din sandbox/i.test(s.last_result.text), s.last_result.text.slice(0, 200));

// 4. write fără aprobare = blocat la timeout
await mission("scrie în blocat.txt: nu trebuie să existe");
s = await waitDone();
check("write fără aprobare: fișierul NU există", !existsSync(join(sandboxDir, "blocat.txt")));
check("write fără aprobare: rezultat spune BLOCKED/refuz", /BLOCKED|refuz/i.test(s.last_result.text), s.last_result.text.slice(0, 200));

// 5. digest greșit refuzat, digest corect execută, one-use
await mission("scrie în nota.txt: aur pe negru");
const approval = await waitApproval();
check("aprobare creată cu digest SHA-256", /^[0-9a-f]{64}$/.test(approval.digest));
check("aprobare arată textul exact", approval.text.includes("nota.txt") && approval.text.includes("aur pe negru"));
let r = await fetch(`${base}/approvals/${approval.id}`, {
  method: "POST", headers: { "content-type": "application/json", ...auth },
  body: JSON.stringify({ digest: "0".repeat(64), decision: "approve" }),
});
check("digest greșit: 409 DIGEST_MISMATCH", r.status === 409 && (await r.text()).includes("DIGEST_MISMATCH"));
check("digest greșit: fișierul încă nu există", !existsSync(join(sandboxDir, "nota.txt")));
r = await fetch(`${base}/approvals/${approval.id}`, {
  method: "POST", headers: { "content-type": "application/json", ...auth },
  body: JSON.stringify({ digest: approval.digest, decision: "approve" }),
});
check("digest corect: aprobat", r.status === 200);
s = await waitDone();
check("write aprobat: fișierul există cu conținutul exact",
  existsSync(join(sandboxDir, "nota.txt")) && readFileSync(join(sandboxDir, "nota.txt"), "utf8") === "aur pe negru");
r = await fetch(`${base}/approvals/${approval.id}`, {
  method: "POST", headers: { "content-type": "application/json", ...auth },
  body: JSON.stringify({ digest: approval.digest, decision: "approve" }),
});
// One-use pe efect, replay idempotent pe decizie (felia recuperării):
// aceeași decizie+digest = ok replayed fără efect nou; altă decizie = 409.
const replayBody = await r.json() as any;
check("one-use: replay aceeași decizie = ok fără efect nou",
  r.status === 200 && replayBody.replayed === true
  && readFileSync(join(sandboxDir, "nota.txt"), "utf8") === "aur pe negru");
r = await fetch(`${base}/approvals/${approval.id}`, {
  method: "POST", headers: { "content-type": "application/json", ...auth },
  body: JSON.stringify({ digest: approval.digest, decision: "reject" }),
});
check("one-use: altă decizie după terminal refuzată 409", r.status === 409);

// 6. sandbox escape blocat
await mission("citește ../events.jsonl");
s = await waitDone();
check("sandbox escape: refuzat, fără conținut scurs",
  /BLOCKED|în afara sandbox|Error/i.test(s.last_result.text) && !s.last_result.text.includes("prev_hash"),
  s.last_result.text.slice(0, 200));

// 6b. M3: nicio operație sandbox nu urmează symlink-uri.
const outsideDir = join(dataDir, "outside-sandbox");
const outsideCanary = join(outsideDir, "canary.txt");
const canaryText = "M3_OUTSIDE_CANARY_must_remain_unchanged";
mkdirSync(outsideDir, { recursive: true });
writeFileSync(outsideCanary, canaryText);
symlinkSync(outsideCanary, join(sandboxDir, "file-link.txt"));
symlinkSync(outsideDir, join(sandboxDir, "dir-link"));
const runSandboxTool = (name: string, args: Record<string, unknown>) =>
  (core as any).executeTool({ id: `m3-${name}`, name, arguments: args });
const linkedFileRead = await runSandboxTool("read_file", { path: "file-link.txt" });
check("M3: citirea symlink-ului de fișier e refuzată fără scurgere",
  linkedFileRead.isError && !linkedFileRead.output.includes(canaryText));
const linkedDirectoryRead = await runSandboxTool("read_file", { path: "dir-link/canary.txt" });
check("M3: citirea prin symlink de director e refuzată fără scurgere",
  linkedDirectoryRead.isError && !linkedDirectoryRead.output.includes(canaryText));
const linkedDirectoryList = await runSandboxTool("list_files", { path: "dir-link" });
check("M3: listarea symlink-ului de director e refuzată fără nume externe",
  linkedDirectoryList.isError && !linkedDirectoryList.output.includes("canary.txt"));
const linkedFileWrite = await runSandboxTool("write_file", { path: "file-link.txt", content: "M3_OVERWRITE" });
check("M3: scrierea prin symlink de fișier e refuzată, canary-ul rămâne intact",
  linkedFileWrite.isError && readFileSync(outsideCanary, "utf8") === canaryText);
const linkedDirectoryWrite = await runSandboxTool("write_file", { path: "dir-link/created.txt", content: "M3_CREATE" });
check("M3: scrierea prin symlink de director e refuzată, fișierul extern nu apare",
  linkedDirectoryWrite.isError && !existsSync(join(outsideDir, "created.txt")));
const hardlinkOutside = join(outsideDir, "hardlink-canary.txt");
const hardlinkInside = join(sandboxDir, "hardlink-canary.txt");
const hardlinkText = "M3_HARDLINK_CANARY_must_remain_unchanged";
writeFileSync(hardlinkOutside, hardlinkText);
linkSync(hardlinkOutside, hardlinkInside);
const hardlinkRead = await runSandboxTool("read_file", { path: "hardlink-canary.txt" });
check("M3: citirea hardlink-ului existent e refuzată fără scurgere",
  hardlinkRead.isError && !hardlinkRead.output.includes(hardlinkText));
const hardlinkWrite = await runSandboxTool("write_file", { path: "hardlink-canary.txt", content: "M3_HARDLINK_OVERWRITE" });
check("M3: scrierea hardlink-ului e refuzată, inode-ul extern rămâne intact",
  hardlinkWrite.isError && readFileSync(hardlinkOutside, "utf8") === hardlinkText);
const symlinkParent = join(dataDir, "m3-root-link-parent");
symlinkSync(outsideDir, symlinkParent);
let rootInitBlocked = false;
try {
  new MeowCore({
    dataDir: join(dataDir, "m3-invalid-root-data"),
    sandboxDir: join(symlinkParent, "must-not-be-created"),
    modelBaseUrl: "http://127.0.0.1:9/v1", model: "heretic-9b", forceMock: true, approvalTimeoutMs: 2500,
  });
} catch { rootInitBlocked = true; }
check("M3: inițializarea refuză părintele-rădăcină symlink fără a crea în afara sandbox-ului",
  rootInitBlocked && !existsSync(join(outsideDir, "must-not-be-created")));
unlinkSync(symlinkParent);
const raceParent = join(dataDir, "m3-race-parent");
const raceSandbox = join(raceParent, "sandbox");
const movedParent = join(dataDir, "m3-race-parent-moved");
const redirectedSandbox = join(outsideDir, "sandbox");
mkdirSync(raceSandbox, { recursive: true });
mkdirSync(redirectedSandbox, { recursive: true });
writeFileSync(join(raceSandbox, "canary.txt"), "M3_PINNED_ROOT_CANARY");
writeFileSync(join(redirectedSandbox, "canary.txt"), "M3_REDIRECTED_ROOT_SECRET");
const raceCore = new MeowCore({
  dataDir: join(dataDir, "m3-race-data"), sandboxDir: raceSandbox,
  modelBaseUrl: "http://127.0.0.1:9/v1", model: "heretic-9b", forceMock: true, approvalTimeoutMs: 2500,
});
renameSync(raceParent, movedParent);
symlinkSync(outsideDir, raceParent);
const runCoreTool = (targetCore: any, name: string, args: Record<string, unknown>) =>
  targetCore.executeTool({ id: `m3-${name}`, name, arguments: args });
const pinnedRead = await runCoreTool(raceCore, "read_file", { path: "canary.txt" });
const pinnedWrite = await runCoreTool(raceCore, "write_file", { path: "new.txt", content: "M3_PINNED_WRITE" });
check("M3: înlocuirea părintelui-rădăcină cu symlink nu redirecționează citirea sau scrierea",
  !pinnedRead.isError && pinnedRead.output === "M3_PINNED_ROOT_CANARY" && !pinnedWrite.isError &&
  existsSync(join(movedParent, "sandbox", "new.txt")) && !existsSync(join(redirectedSandbox, "new.txt")));
raceCore.close();
unlinkSync(raceParent);
renameSync(movedParent, raceParent);
const safeWrite = await runSandboxTool("write_file", { path: "m3-safe/deep/note.txt", content: "sandbox write ok" });
const safeOverwrite = await runSandboxTool("write_file", { path: "m3-safe/deep/note.txt", content: "sandbox overwrite ok" });
const safeRead = await runSandboxTool("read_file", { path: "m3-safe/deep/note.txt" });
const safeList = await runSandboxTool("list_files", { path: "m3-safe/deep" });
check("M3: citirea, scrierea atomică, suprascrierea și listarea normale încă funcționează",
  !safeWrite.isError && !safeOverwrite.isError && !safeRead.isError && safeRead.output === "sandbox overwrite ok" &&
  !safeList.isError && safeList.output.includes("note.txt"));
const modePath = join(sandboxDir, "m3-mode.txt");
writeFileSync(modePath, "old mode content");
chmodSync(modePath, 0o640);
const modeOverwrite = await runSandboxTool("write_file", { path: "m3-mode.txt", content: "new mode content" });
const modeAfter = statSync(modePath);
check("M3: suprascrierea atomică păstrează biții rwx existenți",
  !modeOverwrite.isError && readFileSync(modePath, "utf8") === "new mode content"
  && (modeAfter.mode & 0o777) === 0o640);
const chmodFailurePath = join(sandboxDir, "m3-chmod-failure.txt");
writeFileSync(chmodFailurePath, "old content stays committed");
let chmodFailureRaised = false;
try {
  (core as any).writeSandboxFile(["m3-chmod-failure.txt"], "must not commit", {
    setMode: () => { throw new Error("injected fchmod failure"); },
  });
} catch { chmodFailureRaised = true; }
check("M3: eșecul fchmod înainte de rename păstrează ținta veche",
  chmodFailureRaised && readFileSync(chmodFailurePath, "utf8") === "old content stays committed");
const closeFailurePath = join(sandboxDir, "m3-close-failure.txt");
writeFileSync(closeFailurePath, "old content survives close error");
let closeFailureRaised = false;
try {
  (core as any).writeSandboxFile(["m3-close-failure.txt"], "must not commit", {
    closeTemp: (fd: number) => { closeSync(fd); throw new Error("injected temp close failure"); },
  });
} catch { closeFailureRaised = true; }
check("M3: eșecul close al fișierului temporar înainte de rename păstrează ținta veche",
  closeFailureRaised && readFileSync(closeFailurePath, "utf8") === "old content survives close error");
const parentClosePath = join(sandboxDir, "m3-parent-close.txt");
writeFileSync(parentClosePath, "old content");
let parentCloseRaised = false;
try {
  (core as any).writeSandboxFile(["m3-parent-close.txt"], "new content committed", {
    closeParent: (fd: number) => { closeSync(fd); throw new Error("injected parent close failure"); },
  });
} catch { parentCloseRaised = true; }
check("M3: eroarea de cleanup a descriptorului părinte nu maschează commit-ul reușit",
  !parentCloseRaised && readFileSync(parentClosePath, "utf8") === "new content committed");
const newModePath = join(sandboxDir, "m3-private-new.txt");
const newModeWrite = await runSandboxTool("write_file", { path: "m3-private-new.txt", content: "private" });
const newMode = statSync(newModePath);
check("M3: fișierul nou rămâne privat cu mod 0600",
  !newModeWrite.isError && (newMode.mode & 0o777) === 0o600);

// 7. coadă FIFO: misiune nouă cât una așteaptă aprobare
await mission("scrie în coada1.txt: primul");
const apCoada = await waitApproval();
const queuedResp = await mission("listează fișierele");
check("coadă: a doua misiune intră în coadă, nu eroare",
  queuedResp.http === 202 && queuedResp.body.queued === true && queuedResp.body.position === 1,
  JSON.stringify(queuedResp.body));
s = await status();
check("coadă: vizibilă în status", s.queue_length === 1 && s.queue[0].text.includes("listează"));
r = await fetch(`${base}/approvals/${apCoada.id}`, {
  method: "POST", headers: { "content-type": "application/json", ...auth },
  body: JSON.stringify({ digest: apCoada.digest, decision: "approve" }),
});
check("coadă: aprobarea primei misiuni trece", r.status === 200);
// așteptăm ca ambele să se încheie: coada se golește și misiunea din coadă e ultima
{
  const t0 = Date.now();
  while (Date.now() - t0 < 15000) {
    s = await status();
    if (s.queue_length === 0 && s.mission_state === "done" && s.mission_id === queuedResp.body.mission_id) break;
    await Bun.sleep(100);
  }
}
check("coadă: misiunea din coadă a rulat după prima",
  s.mission_id === queuedResp.body.mission_id && s.mission_state === "done" && s.queue_length === 0,
  JSON.stringify({ id: s.mission_id, state: s.mission_state, q: s.queue_length }));
check("coadă: prima scriere există", existsSync(join(sandboxDir, "coada1.txt")));

// 8. aprobare persistentă peste restart (core nou, aceleași date)
await mission("scrie în persistent.txt: supraviețuiește restartului");
const apPersist = await waitApproval();
const core2 = new MeowCore({
  dataDir, sandboxDir,
  modelBaseUrl: "http://127.0.0.1:9/v1", model: "heretic-9b",
  forceMock: true, approvalTimeoutMs: 2500,
});
const restored = core2.pendingApprovals().find((a) => a.id === apPersist.id);
check("restart: aprobarea pending e restaurată cu același digest",
  !!restored && restored.digest === apPersist.digest);
const wrong = core2.decideApproval(apPersist.id, "0".repeat(64), "approve");
check("restart: digest greșit tot DIGEST_MISMATCH", !wrong.ok && wrong.code === "DIGEST_MISMATCH");
const decided = core2.decideApproval(apPersist.id, apPersist.digest, "approve");
check("restart: aprobarea cu digest corect e acceptată", decided.ok);
await Bun.sleep(300);
check("restart: scrierea s-a executat după restart",
  existsSync(join(sandboxDir, "persistent.txt")) &&
  readFileSync(join(sandboxDir, "persistent.txt"), "utf8") === "supraviețuiește restartului");
s = await waitDone(); // bucla originală se încheie la timeout, fără să șteargă nimic
check("restart: fișierul rămâne după timeout-ul buclei vechi", existsSync(join(sandboxDir, "persistent.txt")));
core2.close();

// 9. event log hash-chain verificabil
const ev = (await (await fetch(`${base}/events?n=200`, { headers: auth })).json()) as any;
check("event log: hash-chain valid", ev.verify.ok === true, JSON.stringify(ev.verify));
check("event log: evenimente FSM + aprobare prezente",
  ev.events.some((e: any) => e.type === "loop:turn:state_transition") &&
  ev.events.some((e: any) => e.type === "approval:decided") &&
  ev.events.some((e: any) => e.type === "approval:timeout"));
s = await status();
console.log(`  tokeni totali cumulați: ${s.tokens.total}, apeluri model: ${s.tokens.model_calls}, înregistrări vault: ${s.brain.facts}, evenimente: ${ev.verify.count}`);

core.close();
server.stop(true);
console.log(failed === 0 ? `SMOKE PASS (${passed}/${passed + failed})` : `SMOKE FAIL (${passed} ok, ${failed} eșuate)`);
process.exit(failed === 0 ? 0 : 1);
