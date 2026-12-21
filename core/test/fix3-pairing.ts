#!/usr/bin/env bun
/**
 * Fix3 (audit Gimi §1 pairing): TTL 5 minute, lock 429 după 5 încercări
 * greșite cu invalidarea codului (rotația o face owner-ul, nu atacatorul),
 * scope/perms alese doar de owner la generarea codului — /pair ignoră
 * privilegiile cerute de solicitant. Timp injectat, fără coduri reale.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ALL_PERMS, DeviceStore, PAIRING_LOCK_MS, PAIRING_TTL_MS } from "../src/auth.ts";
import { MeowCore } from "../src/core.ts";
import { startServer } from "../src/server.ts";

let passed = 0, failed = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${detail}`); }
}
const tmp = () => mkdtempSync(join(tmpdir(), "meow-fix3-pairing-"));
const readCode = (dir: string) => readFileSync(join(dir, "pairing-code.txt"), "utf8").trim();
const readMeta = (dir: string) => JSON.parse(readFileSync(join(dir, "pairing-meta.json"), "utf8")) as any;
const wrongFor = (code: string) => (code === "00000000" ? "11111111" : "00000000");
const T0 = Date.parse("2026-12-20T18:00:00.000Z");

// ─── 1. Boot fără device: local + perms owner, TTL 5 min, cod corect merge ───
{
  const dir = tmp();
  const store = new DeviceStore(dir, { now: () => T0 });
  const raw = readFileSync(join(dir, "pairing-code.txt"), "utf8");
  check("pairing-code.txt conține doar codul (8 cifre)",
    /^\d{8}\n$/.test(raw));
  check("pairing-code.txt + pairing-meta.json sunt 0600",
    (statSync(join(dir, "pairing-code.txt")).mode & 0o777) === 0o600
    && (statSync(join(dir, "pairing-meta.json")).mode & 0o777) === 0o600);
  const meta = readMeta(dir);
  check("metadata boot: scope local, perms owner, attempts 0, fără lock",
    meta.scope === "local" && JSON.stringify(meta.perms) === JSON.stringify(ALL_PERMS)
    && meta.attempts === 0 && meta.locked_until === null, JSON.stringify(meta));
  check("expires_at = generare + 5 minute",
    Date.parse(meta.expires_at) - T0 === PAIRING_TTL_MS && PAIRING_TTL_MS === 300_000);
  const r = store.pair(readCode(dir), "telefon", { now: T0 + 4 * 60_000 });
  check("cod corect în TTL emite token local cu perms owner",
    r.ok && r.scope === "local" && JSON.stringify(r.perms) === JSON.stringify(ALL_PERMS));
  check("cod + metadata consumate la pairing",
    !existsSync(join(dir, "pairing-code.txt")) && !existsSync(join(dir, "pairing-meta.json")));
}

// ─── 2. Cod expirat: refuzat chiar dacă e corect, șters, fără rotație ───
{
  const dir = tmp();
  const store = new DeviceStore(dir, { now: () => T0 });
  const code = readCode(dir);
  const r = store.pair(code, "târziu", { now: T0 + PAIRING_TTL_MS + 1000 });
  check("cod corect dar expirat → refuz 401", !r.ok && r.status === 401, JSON.stringify(r));
  check("expirat: cod + metadata șterse, niciun cod nou generat",
    !existsSync(join(dir, "pairing-code.txt")) && !existsSync(join(dir, "pairing-meta.json")));
  const again = store.pair(code, "târziu", { now: T0 + PAIRING_TTL_MS + 2000 });
  check("după expirare nu mai există cod activ", !again.ok && again.status === 401);
  // Restart fără device = acțiune owner (filesystem): cod proaspăt local.
  const rebooted = new DeviceStore(dir, { now: () => T0 + PAIRING_TTL_MS + 3000 });
  check("restart fără device generează cod proaspăt (TTL nou)",
    existsSync(join(dir, "pairing-code.txt"))
    && Date.parse(readMeta(dir).expires_at) === T0 + PAIRING_TTL_MS + 3000 + PAIRING_TTL_MS
    && rebooted.pairingPending(T0 + PAIRING_TTL_MS + 3000));
}

// ─── 3. Legacy fără metadata: rotit la boot (fără device), nu acceptat ───
{
  const dir = tmp();
  writeFileSync(join(dir, "pairing-code.txt"), "12345678\n", { mode: 0o600 });
  const store = new DeviceStore(dir, { now: () => T0 });
  check("cod legacy fără metadata primește metadata cu TTL la boot",
    existsSync(join(dir, "pairing-meta.json")) && store.pairingPending(T0));
}

// ─── 4. 5 greșeli → lock 429, contor persistent, codul corect vechi moare ───
{
  const dir = tmp();
  let store = new DeviceStore(dir, { now: () => T0 });
  const code = readCode(dir);
  const wrong = wrongFor(code);
  const statuses: number[] = [];
  for (let i = 0; i < 4; i++) {
    const r = store.pair(wrong, "atacator", { now: T0 + i * 1000 });
    statuses.push(r.ok ? 200 : r.status);
  }
  check("primele 4 greșeli → 401", JSON.stringify(statuses) === "[401,401,401,401]", statuses.join());
  check("contorul e persistent în metadata (attempts=4)", readMeta(dir).attempts === 4);
  // Restart în TTL: codul și contorul supraviețuiesc (nu se resetează).
  store = new DeviceStore(dir, { now: () => T0 + 5000 });
  check("restart păstrează codul + contorul", readCode(dir) === code && readMeta(dir).attempts === 4);
  const fifth = store.pair(wrong, "atacator", { now: T0 + 6000 });
  check("a 5-a greșeală → 429 cu retry_after", !fifth.ok && fifth.status === 429
    && (fifth.retry_after_seconds ?? 0) > 0, JSON.stringify(fifth));
  check("la lock codul e invalidat (fișier șters), metadata păstrează lock-ul",
    !existsSync(join(dir, "pairing-code.txt"))
    && Date.parse(readMeta(dir).locked_until) === T0 + 6000 + PAIRING_LOCK_MS);
  const correctOld = store.pair(code, "atacator", { now: T0 + 7000 });
  check("codul corect vechi în lock → 429, fără token",
    !correctOld.ok && correctOld.status === 429);
  // Restart în lock: tot blocat (contor persistent, nu se spală prin reboot).
  store = new DeviceStore(dir, { now: () => T0 + 8000 });
  const afterReboot = store.pair(code, "atacator", { now: T0 + 8000 });
  check("lock supraviețuiește restartului → 429", !afterReboot.ok && afterReboot.status === 429);
  // După expirarea lock-ului codul vechi tot nu merge: owner regenerează.
  const afterLock = store.pair(code, "atacator", { now: T0 + 6000 + PAIRING_LOCK_MS + 1000 });
  check("după lock, codul vechi rămâne mort (401, niciun cod activ)",
    !afterLock.ok && afterLock.status === 401);
}

// ─── 5. Regenerarea de owner deblochează; scope/perms din metadata ───
{
  const dir = tmp();
  const store = new DeviceStore(dir, { now: () => T0 });
  const wrong = wrongFor(readCode(dir));
  for (let i = 0; i < 5; i++) store.pair(wrong, "atacator", { now: T0 + i * 1000 });
  check("setup: pairing blocat", !store.pairingPending(T0 + 6000));
  // Owner-ul setează cloud read/propose pentru device-ul nou.
  const code = store.regeneratePairingCode("cloud", ["read", "propose"], T0 + 7000);
  const meta = readMeta(dir);
  check("regenerare owner: contor resetat, lock ridicat, scope/perms setate",
    meta.attempts === 0 && meta.locked_until === null && meta.scope === "cloud"
    && JSON.stringify(meta.perms) === JSON.stringify(["read", "propose"]));
  const r = store.pair(code, "pi-cloud", { now: T0 + 8000 });
  check("pair după regenerare merge, device cloud read/propose fără admin",
    r.ok && r.scope === "cloud"
    && JSON.stringify(r.perms) === JSON.stringify(["read", "propose"])
    && store.list().find((d) => d.name === "pi-cloud")?.scope === "cloud");
}

// ─── 6. HTTP: /pair ignoră scope/perms cerute; 429 la lock; owner regenerează ───
{
  const dataDir = tmp();
  const sandboxDir = join(dataDir, "sandbox");
  mkdirSync(sandboxDir, { recursive: true });
  const core = new MeowCore({
    dataDir, sandboxDir, modelBaseUrl: "http://127.0.0.1:9/v1", model: "mock",
    forceMock: true, approvalTimeoutMs: 5000,
  });
  const server = startServer(core, "127.0.0.1", 0);
  const base = `http://127.0.0.1:${server.port}`;
  const post = async (path: string, body: unknown, token?: string) => {
    const r = await fetch(base + path, {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { "x-hades-token": token } : {}) },
      body: JSON.stringify(body),
    });
    return { http: r.status, body: (await r.json().catch(() => ({}))) as any };
  };
  try {
    // Boot: solicitantul cere cloud/read, primește local/owner din metadata.
    const boot = await post("/pair", {
      code: readCode(dataDir), name: "lord", scope: "cloud", perms: ["read"],
    });
    check("HTTP boot pair: scope/perms din body ignorate (local + owner)",
      boot.http === 200 && boot.body.scope === "local"
      && JSON.stringify(boot.body.perms) === JSON.stringify(ALL_PERMS), JSON.stringify(boot.body));
    const lord = boot.body.token as string;

    // Owner setează cloud read/propose; solicitantul cere local+admin.
    const gen = await post("/pairing-code", { scope: "cloud", perms: ["read", "propose"] }, lord);
    check("owner generează cod cloud read/propose (răspuns cu scope/perms/expires_at)",
      gen.http === 200 && gen.body.scope === "cloud"
      && JSON.stringify(gen.body.perms) === JSON.stringify(["read", "propose"])
      && typeof gen.body.expires_at === "string");
    const escalate = await post("/pair", {
      code: gen.body.code, name: "solicitant", scope: "local",
      perms: ["read", "propose", "approve", "mission", "admin"],
    });
    check("solicitant cere local+admin → primește doar cloud read/propose",
      escalate.http === 200 && escalate.body.scope === "cloud"
      && JSON.stringify(escalate.body.perms) === JSON.stringify(["read", "propose"])
      && !escalate.body.perms.includes("admin"), JSON.stringify(escalate.body));
    const cloudGen = await post("/pairing-code", { scope: "local" }, escalate.body.token);
    check("device cloud nu poate genera cod de pairing (403)", cloudGen.http === 403);
    const badScope = await post("/pairing-code", { scope: "clould" }, lord);
    check("scope invalid explicit de la owner → 400, nu local tăcut", badScope.http === 400);
    const badPerms = await post("/pairing-code", { scope: "cloud", perms: ["root"] }, lord);
    check("perms invalide explicit → 400", badPerms.http === 400);

    // Lock HTTP: 4×401, a 5-a 429, codul corect vechi 429, owner deblochează.
    const gen2 = await post("/pairing-code", {}, lord);
    check("generare fără body: default local (device-ul lui Lord)",
      gen2.http === 200 && gen2.body.scope === "local");
    const wrong = wrongFor(gen2.body.code as string);
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push((await post("/pair", { code: wrong, name: "x" })).http);
    check("HTTP 5 greșeli → 401,401,401,401,429",
      JSON.stringify(statuses) === "[401,401,401,401,429]", statuses.join());
    const oldCorrect = await post("/pair", { code: gen2.body.code, name: "x" });
    check("HTTP codul corect vechi în lock → 429", oldCorrect.http === 429);
    const gen3 = await post("/pairing-code", {}, lord);
    const unlocked = await post("/pair", { code: gen3.body.code, name: "telefon-nou" });
    check("regenerarea de owner deblochează, pair merge",
      gen3.http === 200 && unlocked.http === 200 && !!unlocked.body.token);
  } finally {
    core.close();
    server.stop(true);
  }
}

console.log(failed === 0 ? `FIX3-PAIRING PASS (${passed}/${passed})`
  : `FIX3-PAIRING FAIL (${passed} ok, ${failed} căzute)`);
process.exit(failed === 0 ? 0 : 1);
