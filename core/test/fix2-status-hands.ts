#!/usr/bin/env bun
/**
 * Slice 2 (audit Gimi, secțiunea 1 status/screen/ACK):
 *  a) GET /status.json public = allowlist public-safe (fără text misiune,
 *     coadă, last_result, summary-uri aprobări); GET /status autentificat
 *     (perm read) = status complet. Canar în misiune/coadă/rezultat.
 *  b) Mâini granulare hands.read / hands.propose / hands.execute + scope
 *     local; cloud nu primește hands.* nici cerut; ACK/invalidate doar de
 *     device-ul destinatar (alt device = 403, acțiunea rămâne pending).
 */
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MeowCore } from "../src/core.ts";
import { startServer } from "../src/server.ts";
import { DeviceStore, defaultPerms, sanitizePerms } from "../src/auth.ts";

let passed = 0, failed = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${detail}`); }
}

const dataDir = mkdtempSync(join(tmpdir(), "meow-fix2-"));
const sandboxDir = join(dataDir, "sandbox");
mkdirSync(sandboxDir, { recursive: true });
writeFileSync(join(sandboxDir, "hello.txt"), "salut");
const core = new MeowCore({
  dataDir, sandboxDir, modelBaseUrl: "http://127.0.0.1:9/v1",
  model: "heretic-9b", forceMock: true, approvalTimeoutMs: 60_000,
});
await core.probeModel();
const server = startServer(core, "127.0.0.1", 0);
const base = `http://127.0.0.1:${server.port}`;

const req = async (method: string, path: string, token?: string, body?: unknown) => {
  const r = await fetch(base + path, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(token ? { "x-hades-token": token } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await r.text();
  let parsed: any = {};
  try { parsed = JSON.parse(text); } catch { /* text brut */ }
  return { http: r.status, body: parsed, text };
};
const get = (p: string, t?: string) => req("GET", p, t);
const post = (p: string, t: string | undefined, b: unknown) => req("POST", p, t, b);
async function waitFor(fn: () => Promise<boolean>, what: string, ms = 15000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) { if (await fn()) return; await Bun.sleep(80); }
  throw new Error("timeout: " + what);
}

// ─── Device-uri ───
const pairCode = readFileSync(join(dataDir, "pairing-code.txt"), "utf8").trim();
const paired = await post("/pair", undefined, { code: pairCode, name: "telefon", scope: "local" });
const lord = paired.body.token as string; // local, default = toate permisiunile
const cloudDev = core.devices.createDevice("cloud-pi", "cloud",
  ["read", "propose", "hands.read", "hands.propose", "hands.execute"]);
const readOnly = core.devices.createDevice("local-readonly", "local", ["read"]).token;
const handsReader = core.devices.createDevice("local-hands-read", "local",
  ["read", "hands.read"]).token;
const otherExec = core.devices.createDevice("alt-telefon", "local").token; // local default complet

console.log("b0. Permisiuni hands.*: default + sanitize");
check("local default primește hands.*",
  ["hands.read", "hands.propose", "hands.execute"].every((p) => defaultPerms("local").includes(p as never)));
check("cloud default NU primește hands.*",
  !defaultPerms("cloud").some((p) => p.startsWith("hands.")));
check("sanitize cloud taie hands.* cerut explicit",
  JSON.stringify(sanitizePerms(["read", "hands.read", "hands.execute"], "cloud")) === JSON.stringify(["read"]));
const cloudListed = core.devices.list().find((d) => d.id === cloudDev.device_id);
check("device cloud creat cu hands.* cerut: stocat fără hands.*",
  !!cloudListed && !cloudListed.perms.some((p) => p.startsWith("hands.")),
  JSON.stringify(cloudListed?.perms));
{
  // Migrare la load: local cu setul complet vechi primește hands.*;
  // local parțial și cloud (chiar cu hands.* pe disc) nu primesc.
  const migDir = mkdtempSync(join(tmpdir(), "meow-fix2-mig-"));
  const mk = (id: string, scope: string, perms: string[]) => ({
    id, name: id, scope, perms, token_hash: "x".repeat(64),
    created_at: new Date().toISOString(), last_seen: null, revoked: false,
  });
  writeFileSync(join(migDir, "devices.json"), JSON.stringify({ version: 1, devices: [
    mk("legacyfull", "local", ["read", "propose", "approve", "mission", "admin"]),
    mk("legacyro", "local", ["read"]),
    mk("legacycloud", "cloud", ["read", "propose", "hands.execute"]),
  ] }));
  const mig = new DeviceStore(migDir).list();
  const byId = (id: string) => mig.find((d) => d.id === id)?.perms ?? [];
  check("migrare: local legacy full-perms primește hands.*",
    ["hands.read", "hands.propose", "hands.execute"].every((p) => byId("legacyfull").includes(p as never)));
  check("migrare: local read-only rămâne fără hands.*",
    !byId("legacyro").some((p) => p.startsWith("hands.")));
  check("migrare: cloud cu hands.* pe disc e curățat",
    !byId("legacycloud").some((p) => p.startsWith("hands.")));
}

console.log("a. Status public-safe vs complet autentificat (canar)");
const canary_MISSION = "canaryMISSION7f3a";
const canary_QUEUE = "canaryQUEUE9b1c";
const canary_RESULT = "canaryRESULT4d2e";
await post("/mission", lord, { text: `scrie în ${canary_MISSION}.txt: salut` });
await waitFor(async () => (await get("/status.json")).body.approvals_count >= 1,
  "aprobare write pending");
await post("/mission", lord, { text: `listează fișierele ${canary_QUEUE}` });
await waitFor(async () => (await get("/status.json")).body.queue_length === 1,
  "a doua misiune în coadă");

const pub = await get("/status.json");
check("GET /status.json fără token: 200", pub.http === 200);
check("public: fără canar misiune/coadă",
  !pub.text.includes(canary_MISSION) && !pub.text.includes(canary_QUEUE));
check("public: fără chei cu conținut (mission/queue/approvals/last_result/identity/self)",
  ["mission", "queue", "approvals", "last_result", "identity", "self", "mission_id"]
    .every((k) => !(k in pub.body)), Object.keys(pub.body).join(","));
check("public: allowlist prezent (FSM, model_mode, counts, health, versiune, timestamps)",
  typeof pub.body.loop_state === "string" && pub.body.model_mode === "mock"
  && pub.body.approvals_count >= 1 && pub.body.queue_length === 1
  && typeof pub.body.version === "string" && typeof pub.body.updated_at === "string"
  && typeof pub.body.memory?.overall === "number" && typeof pub.body.brain?.facts === "number",
  pub.text.slice(0, 300));
const pubWithToken = await get("/status.json", lord);
check("public cu token valid: tot public-safe (fără canar)",
  pubWithToken.http === 200 && !pubWithToken.text.includes(canary_MISSION));

const fullNoToken = await get("/status");
check("GET /status fără token: 401", fullNoToken.http === 401, `http=${fullNoToken.http}`);
const full = await get("/status", lord);
check("GET /status cu token: complet, cu canar misiune + coadă",
  full.http === 200 && full.text.includes(canary_MISSION) && full.text.includes(canary_QUEUE)
  && Array.isArray(full.body.approvals) && Array.isArray(full.body.queue));
const fullCloud = await get("/status", cloudDev.token);
check("GET /status cu token cloud read: 403, fără canar",
  fullCloud.http === 403 && !fullCloud.text.includes(canary_MISSION), `http=${fullCloud.http}`);
const fullReadOnly = await get("/status", readOnly);
check("GET /status cu perm read (local read-only): 200 complet", fullReadOnly.http === 200);

// Curățăm: refuzăm write-ul, coada se golește.
const writeApprovalId = full.body.approvals[0].id as string;
const writeDetail = await get(`/approvals/${writeApprovalId}`, lord);
await post(`/approvals/${writeApprovalId}`, lord,
  { digest: writeDetail.body.digest, decision: "reject" });
await waitFor(async () => {
  const s = (await get("/status", lord)).body;
  return s.mission_state === "done" && s.queue_length === 0;
}, "coadă golită după refuz");
// Canar în rezultat (scenariul auditului: tool output ajuns în last_result).
(core as any).lastResult = {
  text: `rezultat cu ${canary_RESULT}`, stopReason: "done",
  totalTokens: 1, finished_at: new Date().toISOString(),
};
const pub2 = await get("/status.json");
check("public: fără canar din last_result", !pub2.text.includes(canary_RESULT));
const full2 = await get("/status", lord);
check("autentificat: last_result cu canar vizibil (complet)",
  full2.text.includes(canary_RESULT));

console.log("b. Mâini granulare: screen / action / pending / ACK / invalidate");
// Executorul (telefonul lui Lord) raportează ecranul.
const screenPost = await post("/device/screen", lord, {
  package_name: "com.whatsapp",
  elements: [{ text: "Salut", desc: "", class_name: "TextView",
    clickable: true, password: false, bounds: [0, 0, 100, 50] }],
});
check("POST /device/screen hands.execute local: 200", screenPost.http === 200,
  JSON.stringify(screenPost.body));
const cloudScreenGet = await get("/device/screen", cloudDev.token);
check("GET /device/screen cloud: 403", cloudScreenGet.http === 403, `http=${cloudScreenGet.http}`);
const cloudScreenPost = await post("/device/screen", cloudDev.token,
  { package_name: "x", elements: [] });
check("POST /device/screen cloud: 403", cloudScreenPost.http === 403);
const roScreenGet = await get("/device/screen", readOnly);
check("GET /device/screen local fără hands.read: 403", roScreenGet.http === 403);
const hrScreenGet = await get("/device/screen", handsReader);
check("GET /device/screen local hands.read: 200 cu elemente",
  hrScreenGet.http === 200 && hrScreenGet.body.elements?.[0]?.text === "Salut");
const hrScreenPost = await post("/device/screen", handsReader,
  { package_name: "x", elements: [] });
check("POST /device/screen doar hands.read (fără execute): 403", hrScreenPost.http === 403);

const roAction = await post("/device/action", readOnly,
  { action: "tap", x: 10, y: 20, label: "OK" });
check("POST /device/action local read-only: 403 (nu propune)", roAction.http === 403,
  `http=${roAction.http}`);
const cloudAction = await post("/device/action", cloudDev.token,
  { action: "tap", x: 10, y: 20, label: "OK" });
check("POST /device/action cloud: 403", cloudAction.http === 403);
const cloudPending = await get("/device/actions/pending", cloudDev.token);
check("GET /device/actions/pending cloud: 403", cloudPending.http === 403);
const roPending = await get("/device/actions/pending", readOnly);
check("GET /device/actions/pending local fără hands.execute: 403", roPending.http === 403);

// Propunere + aprobare → pending pentru device-ul destinatar (propunătorul).
async function proposeAndApprove(label: string): Promise<string> {
  const prop = await post("/device/action", lord,
    { action: "tap", x: 50, y: 60, label, package_name: "com.whatsapp" });
  if (prop.http !== 202) throw new Error("propunere eșuată: " + JSON.stringify(prop.body));
  const id = prop.body.approval.id as string;
  const detail = await get(`/approvals/${id}`, lord);
  const ok = await post(`/approvals/${id}`, lord,
    { digest: detail.body.digest, decision: "approve" });
  if (ok.http !== 200) throw new Error("aprobare eșuată: " + JSON.stringify(ok.body));
  return id;
}
const actionId = await proposeAndApprove("OK");
const pendingLord = await get("/device/actions/pending", lord);
check("pending: acțiunea e la device-ul destinatar",
  pendingLord.body.actions?.some((a: any) => a.id === actionId));
const pendingOther = await get("/device/actions/pending", otherExec);
check("pending: alt device executor nu o vede",
  !(pendingOther.body.actions ?? []).some((a: any) => a.id === actionId));

const ackWrong = await post(`/device/actions/${actionId}/ack`, otherExec,
  { ok: true, detail: "furat" });
check("ACK device greșit: 403", ackWrong.http === 403, `http=${ackWrong.http} ${ackWrong.text}`);
// Livrare claim-once (felia idempotentă): primul poll a revendicat
// acțiunea, deci nu se re-livrează; ACK-ul greșit n-a consumat-o —
// starea rămâne delivered_uncertain, întrebabilă per ID.
const stillPending = await get("/device/actions/pending", lord);
const opAfterWrongAck = await get(`/operations/${actionId}`, lord);
check("ACK device greșit: fără re-livrare, stare delivered_uncertain per ID",
  !(stillPending.body.actions ?? []).some((a: any) => a.id === actionId)
  && opAfterWrongAck.body.operation?.state === "delivered_uncertain",
  JSON.stringify(opAfterWrongAck.body));
const ackCloud = await post(`/device/actions/${actionId}/ack`, cloudDev.token,
  { ok: true, detail: "cloud" });
check("ACK cloud: 403", ackCloud.http === 403);
const ackOk = await post(`/device/actions/${actionId}/ack`, lord,
  { ok: true, detail: "tap executat", gesture_completed: true, post_state_verified: true, post_package_name: "com.whatsapp" });
check("ACK device corect: 200", ackOk.http === 200, ackOk.text);
const afterAck = await get("/device/actions/pending", lord);
check("după ACK corect: coada țintei goală de acțiune",
  !(afterAck.body.actions ?? []).some((a: any) => a.id === actionId));

// Invalidate: același proprietar.
const action2 = await proposeAndApprove("Continuă");
const approvalsBefore = (await get("/status.json")).body.approvals_count as number;
const invWrong = await post(`/device/actions/${action2}/invalidate`, otherExec,
  { detail: "ecran schimbat (alt device)" });
check("invalidate device greșit: 403", invWrong.http === 403, `http=${invWrong.http}`);
const still2 = await get("/device/actions/pending", lord);
check("invalidate device greșit: acțiunea rămâne pending, fără aprobare nouă",
  still2.body.actions?.some((a: any) => a.id === action2)
  && (await get("/status.json")).body.approvals_count === approvalsBefore);
const invOk = await post(`/device/actions/${action2}/invalidate`, lord,
  { detail: "ecran schimbat" });
check("invalidate device corect: 200 + aprobare nouă",
  invOk.http === 200 && !!invOk.body.new_approval?.id, invOk.text);

console.log(`\nfix2-status-hands: ${passed}/${passed + failed}`);
server.stop(true);
core.close();
process.exit(failed ? 1 : 0);
