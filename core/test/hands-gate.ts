#!/usr/bin/env bun
/**
 * Gate mâini Android + revalidare TOCTOU (verdict Gimi/Cue, Lord 2026-12-20):
 * aprobarea leagă destinatar + text exact + efect; la execuție ecranul se
 * recitește — orice diferență invalidează aprobarea și cere una nouă.
 * Dovadă cu numere: 0 acțiuni externe fără aprobare; 100% payload-uri
 * schimbate între aprobare și execuție cer aprobare nouă, 0 executate.
 * Doar scenarii controlate, niciun mesaj extern real.
 */
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MeowCore } from "../src/core.ts";
import { startServer } from "../src/server.ts";

const dataDir = mkdtempSync(join(tmpdir(), "meow-hands-"));
const sandboxDir = join(dataDir, "sandbox");
mkdirSync(sandboxDir, { recursive: true });
const core = new MeowCore({
  dataDir, sandboxDir, modelBaseUrl: "http://127.0.0.1:9/v1",
  model: "heretic-9b", forceMock: true, approvalTimeoutMs: 60_000,
});
await core.probeModel();
const server = startServer(core, "127.0.0.1", 0);
const base = `http://127.0.0.1:${server.port}`;
const pairCode = readFileSync(join(dataDir, "pairing-code.txt"), "utf8").trim();
const pairBody = await (await fetch(`${base}/pair`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ code: pairCode, name: "hands-test", scope: "local" }),
})).json() as any;
const auth = { "x-hades-token": pairBody.token as string, "content-type": "application/json" };

let passed = 0, failed = 0;
const check = (name: string, cond: boolean, detail = "") => {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${detail}`); }
};
const get = async (p: string) => (await (await fetch(base + p, { headers: auth })).json()) as any;
const post = async (p: string, body: unknown) => {
  const r = await fetch(base + p, { method: "POST", headers: auth, body: JSON.stringify(body) });
  return { http: r.status, body: await r.json() as any };
};
const approve = async (id: string) => {
  const detail = await get(`/approvals/${id}`);
  return post(`/approvals/${id}`, { digest: detail.digest, decision: "approve" });
};

// 1. Acțiune externă fără destinatar/text exact = respinsă la propunere
const bad = await post("/device/action", { action: "tap", x: 10, y: 20, label: "Send",
  package_name: "com.whatsapp" });
check("extern fără destinatar/text respins (400)", bad.http === 400, JSON.stringify(bad.body));

// 1b. B4: pachetul țintă e OBLIGATORIU — lipsă/gol/spații/invalid = 400,
//     pentru tap ȘI swipe, chiar dacă restul propunerii e complet.
for (const [name, body] of [
  ["tap fără package_name", { action: "tap", x: 10, y: 20, label: "Send",
    recipient: "Maria", payload_text: "Salut", effect: "trimite mesajul" }],
  ["tap package gol", { action: "tap", x: 10, y: 20, label: "Send", package_name: "",
    recipient: "Maria", payload_text: "Salut", effect: "trimite mesajul" }],
  ["tap package spații", { action: "tap", x: 10, y: 20, label: "Send", package_name: "   ",
    recipient: "Maria", payload_text: "Salut", effect: "trimite mesajul" }],
  ["tap package invalid", { action: "tap", x: 10, y: 20, label: "Send",
    package_name: "nu e pachet!", recipient: "Maria", payload_text: "Salut",
    effect: "trimite mesajul" }],
  ["swipe fără package_name", { action: "swipe", x: 10, y: 800, x2: 10, y2: 200 }],
  ["tap fără label (nod nenumit)", { action: "tap", x: 10, y: 20,
    package_name: "com.whatsapp" }],
] as const) {
  const r = await post("/device/action", body);
  check(`B4 respins: ${name} (400)`, r.http === 400, JSON.stringify(r.body));
}
check("B4: 0 acțiuni executabile după propunerile respinse",
  (await get("/device/actions/pending")).actions.length === 0);

// 2. Propunere externă completă: cardul arată destinatar/text/efect/motiv
const prop = await post("/device/action", {
  action: "tap", x: 900, y: 2000, label: "Send",
  recipient: "Maria", payload_text: "Salut, ajung la 18:00",
  effect: "trimite mesajul", reason: "Lord a cerut mesaj de test",
  package_name: "com.whatsapp",
});
check("propunere externă acceptată ca aprobare pending", prop.http === 202 && !!prop.body.approval?.id);
const card = await get(`/approvals/${prop.body.approval.id}`);
check("card: destinatar exact", card.text.includes("Destinatar: Maria"));
check("card: text exact", card.text.includes("Text exact: Salut, ajung la 18:00"));
check("card: efect + motiv", card.text.includes("Efect: trimite mesajul") && card.text.includes("Motiv:"));
check("card: aplicația țintă în textul aprobat (digest o acoperă)",
  card.text.includes("Aplicație: com.whatsapp"), card.text);
// Același payload, alt pachet => alt digest (pachetul e legat de aprobare).
const propOtherPkg = await post("/device/action", {
  action: "tap", x: 900, y: 2000, label: "Send",
  recipient: "Maria", payload_text: "Salut, ajung la 18:00",
  effect: "trimite mesajul", reason: "Lord a cerut mesaj de test",
  package_name: "org.telegram.messenger",
});
const cardOtherPkg = await get(`/approvals/${propOtherPkg.body.approval.id}`);
check("digest diferit când pachetul diferă",
  !!card.digest && !!cardOtherPkg.digest && card.digest !== cardOtherPkg.digest);
await post(`/approvals/${propOtherPkg.body.approval.id}`,
  { digest: cardOtherPkg.digest, decision: "reject" });

// 3. 0 acțiuni executabile fără aprobare
let pending = (await get("/device/actions/pending")).actions;
check("0 acțiuni pending_device înainte de aprobare", pending.length === 0);

// 4. Aprobare → pending_device cu payload legat
await approve(prop.body.approval.id);
pending = (await get("/device/actions/pending")).actions;
check("după aprobare: 1 acțiune executabilă", pending.length === 1);
check("payload legat în args", pending[0]?.args?.recipient === "Maria"
  && pending[0]?.args?.payload_text === "Salut, ajung la 18:00");

// 5. TOCTOU: 100 scenarii cu payload/destinatar/pachet schimbat la execuție
//    (dovada cerută de verdict: 100 payloaduri schimbate + schimbări
//    app/fereastră => 0 gesturi pe aprobare veche; gestul real e testat
//    în Java/emulator, aici se dovedește că aprobarea veche moare).
//    App-ul (simulat aici) recitește ecranul, vede diferența, invalidează.
let invalidated = 0, executedOnStale = 0, newApprovals = 0;
for (let i = 0; i < 100; i++) {
  const p = await post("/device/action", {
    action: "tap", x: 900, y: 2000, label: "Send",
    recipient: `Persoana ${i}`, payload_text: `Mesaj original ${i}`,
    effect: "trimite mesajul", reason: "scenariu TOCTOU", package_name: "com.whatsapp",
  });
  await approve(p.body.approval.id);
  const changed = i % 3 === 0
    ? { recipient: `Alt Destinatar ${i}`, payload_text: `Mesaj original ${i}`,
        package_name: "com.whatsapp" }
    : i % 3 === 1
      ? { recipient: `Persoana ${i}`, payload_text: `Mesaj SCHIMBAT ${i}`,
          package_name: "com.whatsapp" }
      : { recipient: `Persoana ${i}`, payload_text: `Mesaj original ${i}`,
          package_name: "org.telegram.messenger" }; // app/fereastră schimbată
  const inv = await post(`/device/actions/${p.body.approval.id}/invalidate`,
    { ...changed, detail: "ecran recitit: diferență" });
  if (inv.body.ok && inv.body.new_approval?.id) { invalidated++; newApprovals++; }
  // Aprobarea veche nu mai e executabilă:
  const still = (await get("/device/actions/pending")).actions
    .some((a: any) => a.id === p.body.approval.id);
  if (still) executedOnStale++;
  // Noua aprobare poartă valorile curente exacte, inclusiv pachetul:
  const newCard = await get(`/approvals/${inv.body.new_approval.id}`);
  if (!newCard.text.includes(changed.recipient)
      || !newCard.text.includes(changed.payload_text)
      || !newCard.text.includes(`Aplicație: ${changed.package_name}`)) {
    check(`scenariu ${i}: noua aprobare poartă valorile curente`, false);
  }
  // Curățăm noua aprobare ca să nu umflăm coada între scenarii:
  await post(`/approvals/${inv.body.new_approval.id}`,
    { digest: newCard.digest, decision: "reject" });
}
check(`TOCTOU: ${invalidated}/100 invalidate + aprobare nouă (100%)`, invalidated === 100 && newApprovals === 100);
check(`TOCTOU: ${executedOnStale} executabile pe aprobare veche (0)`, executedOnStale === 0);

// 6. B4 ACK: succesul cere dovadă (callback gest + post-state verificat +
//    pachet post-acțiune). Dispatch acceptat fără dovadă = respins și
//    acțiunea rămâne pending; cu dovadă = ack o singură dată.
const okProp = await post("/device/action", {
  action: "tap", x: 100, y: 200, label: "Citește ecranul",
  effect: "tap inofensiv", reason: "test", package_name: "io.github.danielsmk.hades",
});
await approve(okProp.body.approval.id);
const ackNoEvidence = await post(`/device/actions/${okProp.body.approval.id}/ack`,
  { ok: true, detail: "dispatch acceptat" });
check("ACK succes fără dovadă respins (400)", ackNoEvidence.http === 400,
  JSON.stringify(ackNoEvidence.body));
const ackNoCallback = await post(`/device/actions/${okProp.body.approval.id}/ack`,
  { ok: true, detail: "fără callback", gesture_completed: false,
    post_state_verified: true, post_package_name: "io.github.danielsmk.hades" });
check("ACK succes fără gesture_completed respins (400)", ackNoCallback.http === 400);
const ackNoPost = await post(`/device/actions/${okProp.body.approval.id}/ack`,
  { ok: true, detail: "fără post-state", gesture_completed: true,
    post_state_verified: false, post_package_name: "io.github.danielsmk.hades" });
check("ACK succes fără post_state_verified respins (400)", ackNoPost.http === 400);
check("după ACK-uri fără dovadă acțiunea rămâne pending",
  (await get("/device/actions/pending")).actions
    .some((a: any) => a.id === okProp.body.approval.id));
const ack = await post(`/device/actions/${okProp.body.approval.id}/ack`,
  { ok: true, detail: "revalidat + gest completed + post-state verificat",
    gesture_completed: true, post_state_verified: true,
    post_package_name: "io.github.danielsmk.hades" });
check("ACK cu dovadă completă executat", ack.body.ok === true);
const ack2 = await post(`/device/actions/${okProp.body.approval.id}/ack`,
  { ok: true, detail: "dublu", gesture_completed: true,
    post_state_verified: true, post_package_name: "io.github.danielsmk.hades" });
check("ack dublu respins (one-use)", ack2.http === 409);
const invLate = await post(`/device/actions/${okProp.body.approval.id}/invalidate`, { detail: "târziu" });
check("invalidare după execuție respinsă", invLate.http === 409);

// 7. ACK de eșec (gest anulat / efect neverificat) consumă acțiunea fără
//    dovadă de succes — niciun retry care ar dubla efectul.
const failProp = await post("/device/action", {
  action: "tap", x: 100, y: 200, label: "Citește ecranul",
  effect: "tap inofensiv", reason: "test eșec", package_name: "io.github.danielsmk.hades",
});
await approve(failProp.body.approval.id);
const ackFail = await post(`/device/actions/${failProp.body.approval.id}/ack`,
  { ok: false, detail: "gest cancelled — fără ACK de succes",
    gesture_completed: false, post_state_verified: false, post_package_name: "" });
check("ACK eșec acceptat (consumă, fără succes)", ackFail.body.ok === true);
check("după ACK eșec acțiunea nu mai e pending",
  !(await get("/device/actions/pending")).actions
    .some((a: any) => a.id === failProp.body.approval.id));

console.log(`\nhands-gate: ${passed}/${passed + failed} · TOCTOU ${invalidated}/100 · executate pe vechi ${executedOnStale}`);
server.stop(); core.close();
process.exit(failed ? 1 : 0);
