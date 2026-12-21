#!/usr/bin/env bun
/**
 * Desktop subțire 8a (Gimi): PWA desktop cu cookie HttpOnly (0 token în
 * renderer) + aprobare/digest identice între suprafețe. 50 de fluxuri
 * încrucișate: inițiat desktop → aprobat „Android" (token header) și
 * invers, același digest, duplicatul refuzat, execuție exact o dată
 * (jobul apare o singură dată). Date temporare, model mock.
 */
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MeowCore } from "../src/core.ts";
import { startServer } from "../src/server.ts";

let passed = 0, failed = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${detail}`); }
}

const dataDir = mkdtempSync(join(tmpdir(), "meow-desktop-"));
const sandboxDir = join(dataDir, "sandbox");
mkdirSync(sandboxDir, { recursive: true });
const core = new MeowCore({
  dataDir, sandboxDir, modelBaseUrl: "http://127.0.0.1:9/v1",
  model: "heretic-9b", forceMock: true, approvalTimeoutMs: 60_000,
});
await core.probeModel();
const server = startServer(core, "127.0.0.1", 0);
const base = `http://127.0.0.1:${server.port}`;
const post = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(base + path, { method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body) });

// ─── Shell desktop: manifest/SW/icon, 0 token accesibil renderer-ului ───
const html = await (await fetch(`${base}/`)).text();
check("HTML: fără localStorage/sessionStorage/token în JS",
  !html.includes("localStorage") && !html.includes("sessionStorage")
  && !html.includes("hades_session") && !html.includes("document.cookie"));
check("HTML: manifest + SW + SSE + scurtături desktop",
  html.includes("manifest.webmanifest") && html.includes("serviceWorker")
  && html.includes("EventSource") && html.includes("ctrlKey"));
const manifest = await (await fetch(`${base}/manifest.webmanifest`)).json() as any;
check("manifest instalabil (standalone, icon)", manifest.display === "standalone"
  && manifest.icons?.[0]?.src === "/icon.svg");
const sw = await (await fetch(`${base}/sw.js`)).text();
check("SW cache-uiește doar shell-ul, nu API-ul",
  sw.includes('"/manifest.webmanifest"') && !sw.includes("/status")
  && !sw.includes("/approvals"));

// ─── Pairing desktop: token doar în cookie HttpOnly, body fără token ───
const code = readFileSync(join(dataDir, "pairing-code.txt"), "utf8").trim();
const pairRes = await post("/pair", { code, name: "desktop", cookie: true });
const pairBody = await pairRes.json() as any;
const setCookie = pairRes.headers.get("set-cookie") ?? "";
check("pair desktop: body FĂRĂ token", pairRes.ok && !("token" in pairBody)
  && !JSON.stringify(pairBody).includes("token_hash"));
check("cookie HttpOnly + SameSite=Strict + Path=/",
  setCookie.includes("HttpOnly") && setCookie.includes("SameSite=Strict")
  && setCookie.includes("Path=/"));
const cookie = setCookie.split(";")[0]!; // harness-ul îl citește din header; JS-ul paginii nu poate
const desktop = { cookie, "x-hades-client": "desktop" };
check("desktop autentificat prin cookie: GET /status 200",
  (await fetch(`${base}/status`, { headers: { cookie } })).status === 200);
check("CSRF: mutație cookie fără x-hades-client = 403",
  (await post("/jobs", { title: "x", mission_text: "y" }, { cookie })).status === 403);

// ─── Device „Android": token header, ca app-ul v0.20 ───
const code2 = await (await post("/pairing-code", {}, desktop)).json() as any;
const androidPair = await (await post("/pair",
  { code: code2.code, name: "android-emulator" })).json() as any;
check("pair Android: token în body (fluxul existent neatins)",
  typeof androidPair.token === "string" && androidPair.token.length > 20);
const android = { "x-hades-token": androidPair.token as string };

// ─── 50 fluxuri încrucișate, digest identic, 0 execuții duplicate ───
let flows = 0, sameDigest = 0, dupRefused = 0, executedOnce = 0;
for (let i = 0; i < 50; i++) {
  const desktopInitiates = i % 2 === 0;
  const initiator = desktopInitiates ? desktop : android;
  const approver = desktopInitiates ? android : desktop;
  const title = `flux-${i}`;
  const before = core.features.jobs().filter((j) => j.title === title).length;
  const init = await (await post("/jobs",
    { title, mission_text: `misiune ${i}`, interval_minutes: 60 }, initiator)).json() as any;
  if (!init.approval?.id || !init.approval?.digest) break;
  // Cealaltă suprafață vede același digest prin detaliul autentificat.
  const detail = await (await fetch(`${base}/approvals/${init.approval.id}`,
    { headers: approver })).json() as any;
  if (detail.digest === init.approval.digest) sameDigest++;
  const decide = await post(`/approvals/${init.approval.id}`,
    { digest: detail.digest, decision: "approve" }, approver);
  // Duplicat pe ambele suprafețe: one-use, refuzat.
  // Aceeași decizie repetată = replay idempotent (replayed, fără efect nou);
  // decizia opusă după terminal = refuz 409 pe ambele suprafețe.
  const dupA = await (await post(`/approvals/${init.approval.id}`,
    { digest: detail.digest, decision: "approve" }, approver)).json() as any;
  const dupB = await post(`/approvals/${init.approval.id}`,
    { digest: detail.digest, decision: "reject" }, initiator);
  if (decide.ok && dupA.replayed === true && dupB.status === 409) dupRefused++;
  const after = core.features.jobs().filter((j) => j.title === title).length;
  if (after - before === 1) executedOnce++;
  flows++;
}
check(`50 fluxuri încrucișate desktop↔Android`, flows === 50, `flows=${flows}`);
check("același digest pe ambele suprafețe: 50/50", sameDigest === 50, `${sameDigest}`);
check("duplicat = replay fără efect + decizie opusă 409: 50/50", dupRefused === 50, `${dupRefused}`);
check("execuție exact o dată (job creat o dată): 50/50", executedOnce === 50, `${executedOnce}`);

// Logout șterge cookie-ul.
const logout = await post("/logout", {}, desktop);
check("logout: cookie șters (Max-Age=0)",
  (logout.headers.get("set-cookie") ?? "").includes("Max-Age=0"));

server.stop(true);
console.log(`\ndesktop: ${passed} trecute, ${failed} eșuate`);
process.exit(failed ? 1 : 0);
