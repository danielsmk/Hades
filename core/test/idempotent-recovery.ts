#!/usr/bin/env bun
/**
 * Recuperare idempotentă (felia 1): 100 întreruperi injectate —
 * 25 înainte de acceptare (răspuns pierdut, retry cu aceeași cheie),
 * 25 după acceptare / înainte de aprobare (restart),
 * 25 după aprobare / înainte de efect (restart),
 * 25 după efect / înainte de ACK (livrare incertă, restart).
 * Invariant: 0 efecte duplicate (gestul simulat se execută o singură
 * dată per operație), stare finală identificabilă per ID, digestul
 * rămâne obligatoriu (ID-ul nu acordă permisiuni).
 * Doar scenarii controlate, niciun mesaj extern real.
 */
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MeowCore } from "../src/core.ts";
import { startServer } from "../src/server.ts";

let passed = 0, failed = 0;
const check = (name: string, cond: boolean, detail = "") => {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${detail}`); }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function freshCore(dataDir: string): MeowCore {
  const sandboxDir = join(dataDir, "sandbox");
  mkdirSync(sandboxDir, { recursive: true });
  return new MeowCore({
    dataDir, sandboxDir, modelBaseUrl: "http://127.0.0.1:9/v1",
    model: "heretic-9b", forceMock: true, approvalTimeoutMs: 60_000,
  });
}
const propose = (core: MeowCore, opId: string, i: number) =>
  core.proposeDeviceAction({
    action: "tap", x: 10, y: 20, label: "Send", device_id: "dev-1",
    recipient: `Persoana ${i}`, payload_text: `Mesaj ${i}`,
    effect: "trimite mesajul", reason: "test recuperare",
    package_name: "com.whatsapp", operation_id: opId,
  });
const ackOk = (core: MeowCore, id: string) => core.ackDeviceAction(
  id, true, "gest completed + post-state verificat", "dev-1",
  { gesture_completed: true, post_state_verified: true,
    post_package_name: "com.whatsapp" });

let interruptions = 0, duplicateEffects = 0, identifiable = 0;
const phases = ["A-înainte-acceptare", "B-după-acceptare",
  "C-după-aprobare", "D-după-efect"] as const;

for (const phase of phases) {
  for (let i = 0; i < 25; i++) {
    interruptions++;
    const dataDir = mkdtempSync(join(tmpdir(), "meow-idem-"));
    const opId = `op-${phase[0]}-${i}-recuperare`;
    let core = freshCore(dataDir);
    let deliveries = 0;
    const deliver = () => {
      const got = core.pendingDeviceActions("dev-1")
        .filter((a) => a.operation_id === opId);
      deliveries += got.length; // app-ul simulat execută gestul la livrare
      return got;
    };

    const first = propose(core, opId, i);
    if (phase === "A-înainte-acceptare") {
      // Răspunsul acceptării se pierde; clientul reîncearcă aceeași cheie.
      const retry = propose(core, opId, i);
      if (retry.id !== first.id) duplicateEffects++;
      if (core.pendingApprovals().length !== 1) duplicateEffects++;
    } else if (phase === "B-după-acceptare") {
      core.close(); core = freshCore(dataDir); // restart înainte de aprobare
      const st = core.operationStatus(opId);
      if (st?.state !== "awaiting_approval") duplicateEffects++;
      const retry = propose(core, opId, i);
      if (retry.id !== first.id) duplicateEffects++;
      // ID-ul nu acordă permisiuni: digest greșit = refuz, chiar cu ID valid.
      const bad = core.decideApproval(first.id, opId, "approve");
      if (bad.ok) duplicateEffects++;
    } else if (phase === "C-după-aprobare") {
      const d = core.decideApproval(first.id, first.digest, "approve");
      if (!d.ok) duplicateEffects++;
      core.close(); core = freshCore(dataDir); // restart după aprobare
      if (core.operationStatus(opId)?.state !== "pending_device") duplicateEffects++;
    } else {
      core.decideApproval(first.id, first.digest, "approve");
      deliver(); // efectul are loc, ACK-ul se pierde (deconectare)
      core.close(); core = freshCore(dataDir);
      if (core.operationStatus(opId)?.state !== "delivered_uncertain") duplicateEffects++;
      deliver(); // reconectare: NU se re-livrează
    }

    if (phase === "A-înainte-acceptare" || phase === "B-după-acceptare") {
      const detail = core.approvalDetail(first.id);
      const d = core.decideApproval(first.id, detail?.digest ?? "", "approve");
      if (!d.ok) duplicateEffects++;
    }
    if (phase !== "D-după-efect") {
      deliver();
      deliver(); // poll repetat înainte de ACK: fără re-livrare
    }

    // Închidere explicită: ACK (sau anulare la fiecare al 5-lea caz D).
    if (phase === "D-după-efect" && i % 5 === 4) {
      const c = core.cancelOperation(opId);
      const st = core.operationStatus(opId);
      if (!c.ok || st?.state !== "cancelled" || !st.effect_uncertain) duplicateEffects++;
      if (ackOk(core, first.id).ok) duplicateEffects++; // târziu, după anulare
      deliver();
    } else {
      if (!ackOk(core, first.id).ok) duplicateEffects++;
      // Replay decizie după terminal: aceeași decizie+digest = ok, fără efect.
      const replay = core.decideApproval(first.id, first.digest, "approve");
      if (!replay.ok || !replay.replayed) duplicateEffects++;
      const other = core.decideApproval(first.id, first.digest, "reject");
      if (other.ok) duplicateEffects++;
    }
    if (deliveries > 1) duplicateEffects += deliveries - 1;
    if (deliveries === 0) duplicateEffects++;
    const final = core.operationStatus(opId);
    if (final?.terminal && final.deliveries === 1) identifiable++;
    core.close();
  }
}
check(`întreruperi injectate: ${interruptions}/100`, interruptions === 100);
check(`efecte duplicate: ${duplicateEffects} (0)`, duplicateEffects === 0);
check(`stare finală identificabilă per ID: ${identifiable}/100`,
  identifiable === 100);

// ─── Conflict / cheie invalidă / status fără digest ───
{
  const dataDir = mkdtempSync(join(tmpdir(), "meow-idem-x-"));
  const core = freshCore(dataDir);
  const a = propose(core, "op-conflict-1", 1);
  let conflict = "";
  try { propose(core, "op-conflict-1", 2); } catch (e) {
    conflict = (e as { code?: string }).code ?? "";
  }
  check("aceeași cheie + alt payload = IDEMPOTENCY_CONFLICT, fără aprobare nouă",
    conflict === "IDEMPOTENCY_CONFLICT" && core.pendingApprovals().length === 1);
  let invalid = "";
  try { propose(core, "x", 1); } catch (e) {
    invalid = (e as { code?: string }).code ?? "";
  }
  check("operation_id invalid respins", invalid === "OPERATION_ID_INVALID");
  const st = core.operationStatus("op-conflict-1") as unknown as Record<string, unknown>;
  check("statusul per ID nu expune digest/amprentă",
    !!st && !("approval_digest" in st) && !("payload_hash" in st)
    && !("digest" in st));
  check("ID necunoscut = null (unknown, nu „sigur neexecutat”)",
    core.operationStatus("op-inexistent-1") === null);
  // Anulare aprobare pending pe ID + replay anulare + decizie după anulare.
  const c1 = core.cancelOperation("op-conflict-1");
  const c2 = core.cancelOperation(a.id);
  check("anulare pe ID + replay anulare idempotent",
    c1.ok && c2.ok && c2.replayed === true
    && core.operationStatus(a.id)?.state === "cancelled");
  check("decizie după anulare refuzată (anulare ≠ aprobare)",
    !core.decideApproval(a.id, a.digest, "approve").ok);
  core.close();
}

// ─── Misiune: dedup la retry + anulare în coadă ───
{
  const dataDir = mkdtempSync(join(tmpdir(), "meow-idem-m-"));
  const core = freshCore(dataDir);
  const r1 = await core.runMission("listează fișierele",
    { operation_id: "op-misiune-1" });
  for (let k = 0; k < 100
       && core.operationStatus("op-misiune-1")?.state !== "done"; k++) {
    await sleep(50);
  }
  const r2 = await core.runMission("listează fișierele",
    { operation_id: "op-misiune-1" });
  const lordMsgs = core.features.conversations().conversations
    .flatMap((c) => c.messages)
    .filter((m) => m.role === "lord" && m.text === "listează fișierele").length;
  check("misiune: retry aceeași cheie = aceeași misiune, fără re-rulare",
    r2.replayed === true && r2.mission_id === r1.mission_id && lordMsgs === 1
    && core.operationStatus("op-misiune-1")?.state === "done",
    JSON.stringify({ r1, r2, lordMsgs }));
  // Misiune în coadă în spatele uneia care așteaptă aprobare: anulabilă.
  const blocker = await core.runMission("scrie în blocaj.txt: x",
    { operation_id: "op-misiune-blocaj" });
  for (let k = 0; k < 100 && !core.pendingApprovals().length; k++) await sleep(50);
  const queued = await core.runMission("listează fișierele",
    { operation_id: "op-misiune-coada" });
  const cancel = core.cancelOperation("op-misiune-coada");
  const retryCancelled = await core.runMission("listează fișierele",
    { operation_id: "op-misiune-coada" });
  check("misiune în coadă anulată pe ID; retry-ul nu o reînvie",
    queued.queued && cancel.ok
    && core.operationStatus("op-misiune-coada")?.state === "cancelled"
    && retryCancelled.replayed === true
    && retryCancelled.state === "cancelled");
  const ap = core.pendingApprovals()[0]!;
  core.decideApproval(ap.id, ap.digest, "reject");
  for (let k = 0; k < 100
       && core.operationStatus(blocker.operation_id)?.state !== "done"; k++) {
    await sleep(50);
  }
  core.close();
}

// ─── Crash în `executing`: idempotent se reia o dată, ne-idempotent = uncertain ───
{
  const dataDir = mkdtempSync(join(tmpdir(), "meow-idem-j-"));
  let core = freshCore(dataDir);
  const jobAp = core.proposeJob("Job test", "listează fișierele", 60,
    "op-job-crash-1");
  core.decideApproval(jobAp.id, jobAp.digest, "approve");
  await sleep(50);
  check("job creat o dată după aprobare", core.features.jobs().length === 1);
  // Simulăm crash după efect, înainte de confirmare: executing pe disc.
  const statePath = join(dataDir, "state.json");
  const state = JSON.parse(readFileSync(statePath, "utf8"));
  state.approvals.push({ ...jobAp, status: "approved", exec_state: "executing" });
  for (const op of state.operations) {
    if (op.operation_id === "op-job-crash-1") op.state = "executing";
  }
  // + o aprobare ne-idempotentă (delegate) prinsă în executing, cu misiune.
  state.missions.push({ id: "misunc01", operation_id: "op-misiune-uncertain",
    text: "deleagă lui pi: x", state: "running",
    queued_at: new Date().toISOString() });
  state.operations.push({ operation_id: "op-misiune-uncertain", kind: "mission",
    ref_id: "misunc01", payload_hash: "x", state: "running",
    created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    mission_id: "misunc01", deliveries: 0 });
  state.approvals.push({ id: "apunc001", operation_id: "op-delegate-uncertain",
    mission_id: "misunc01", tool: "delegate_to_pi", text: "delegate_to_pi",
    digest: "d".repeat(64), created_at: new Date().toISOString(),
    expires_at: new Date(Date.now() + 60_000).toISOString(),
    status: "approved", exec_state: "executing", args: { task: "x" } });
  state.operations.push({ operation_id: "op-delegate-uncertain",
    kind: "approval", ref_id: "apunc001", tool: "delegate_to_pi",
    payload_hash: "y", state: "executing", decision: "approve",
    approval_digest: "d".repeat(64),
    created_at: new Date().toISOString(), updated_at: new Date().toISOString(),
    mission_id: "misunc01", deliveries: 0 });
  writeFileSync(statePath, JSON.stringify(state, null, 1));
  core.close();
  core = freshCore(dataDir);
  core.resume();
  await sleep(150);
  check("crash în executing (job, idempotent): reluat, tot 1 job, stare done",
    core.features.jobs().length === 1
    && core.operationStatus("op-job-crash-1")?.state === "done",
    JSON.stringify(core.operationStatus("op-job-crash-1")));
  check("crash în executing (delegate, ne-idempotent): uncertain, fără re-execuție",
    core.operationStatus("op-delegate-uncertain")?.state === "uncertain"
    && core.operationStatus("op-delegate-uncertain")?.effect_uncertain === true
    && core.operationStatus("op-misiune-uncertain")?.state === "uncertain");
  core.close();
}

// ─── HTTP: operation_id, status, cancel, conflict, unknown ───
{
  const dataDir = mkdtempSync(join(tmpdir(), "meow-idem-h-"));
  const core = freshCore(dataDir);
  const server = startServer(core, "127.0.0.1", 0);
  const base = `http://127.0.0.1:${server.port}`;
  const pairCode = readFileSync(join(dataDir, "pairing-code.txt"), "utf8").trim();
  const pairBody = await (await fetch(`${base}/pair`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ code: pairCode, name: "idem-test" }),
  })).json() as any;
  const auth = { "x-hades-token": pairBody.token as string,
    "content-type": "application/json" };
  const post = async (p: string, body: unknown) => {
    const r = await fetch(base + p, { method: "POST", headers: auth,
      body: JSON.stringify(body) });
    return { http: r.status, body: await r.json() as any };
  };
  const get = async (p: string) => {
    const r = await fetch(base + p, { headers: auth });
    return { http: r.status, body: await r.json() as any };
  };
  const m1 = await post("/mission",
    { text: "listează fișierele", operation_id: "op-http-misiune-1" });
  const m2 = await post("/mission",
    { text: "listează fișierele", operation_id: "op-http-misiune-1" });
  check("HTTP misiune retry: același mission_id, replayed",
    m1.body.mission_id === m2.body.mission_id && m2.body.replayed === true
    && m1.body.operation_id === "op-http-misiune-1");
  const conflict = await post("/mission",
    { text: "altceva complet", operation_id: "op-http-misiune-1" });
  check("HTTP conflict aceeași cheie alt payload: 409",
    conflict.http === 409 && conflict.body.error === "IDEMPOTENCY_CONFLICT");
  const unknown = await get("/operations/op-nu-exista-1");
  check("HTTP status necunoscut: 404 state=unknown",
    unknown.http === 404 && unknown.body.state === "unknown");
  const act = await post("/device/action", { action: "tap", x: 1, y: 2,
    label: "OK", package_name: "com.whatsapp",
    operation_id: "op-http-actiune-1" });
  const actRetry = await post("/device/action", { action: "tap", x: 1, y: 2,
    label: "OK", package_name: "com.whatsapp",
    operation_id: "op-http-actiune-1" });
  check("HTTP acțiune device retry: aceeași aprobare",
    act.body.approval.id === actRetry.body.approval.id
    && act.body.operation_id === "op-http-actiune-1");
  const cancel = await post("/operations/op-http-actiune-1/cancel", {});
  const status = await get("/operations/op-http-actiune-1");
  check("HTTP anulare pe ID + status cancelled",
    cancel.body.ok === true && status.body.operation.state === "cancelled");
  server.stop(true); core.close();
}

console.log(`\nidempotent-recovery: ${passed}/${passed + failed} · întreruperi ${interruptions}/100 · duplicate ${duplicateEffects} · identificabile ${identifiable}/100`);
process.exit(failed ? 1 : 0);
