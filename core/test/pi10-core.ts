#!/usr/bin/env bun
/** Patch 10 improvements (pi debate 2026-12-21 13:05) — grup core:
 * 1 provider-selection error vizibil, 3 confidence normalizat idempotent,
 * 9 events_integrity persistent, 10 expirare aprobare sincronă la decide,
 * 11 update_publish pending_exec blochează downgrade, 12 url sanitizat. */
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MeowCore, sanitizePayload } from "../src/core.ts";

let passed = 0, failed = 0;
const check = (name: string, cond: boolean, detail = "") => {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${detail}`); }
};
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
function freshCore(dataDir: string, approvalTimeoutMs = 60_000): MeowCore {
  const sandboxDir = join(dataDir, "sandbox");
  mkdirSync(sandboxDir, { recursive: true });
  return new MeowCore({
    dataDir, sandboxDir, modelBaseUrl: "http://127.0.0.1:9/v1",
    model: "heretic-9b", forceMock: true, approvalTimeoutMs,
  });
}
const tmp = (p: string) => mkdtempSync(join(tmpdir(), p));

// 12. url cu token în query nu ajunge integral în payload sanitizat
{
  const out = sanitizePayload({ url: "https://x.test/p?token=SECRET123", n: 1 }) as any;
  check("12 url devine url_len, fără secret",
    out.url === undefined && typeof out.url_len === "number"
    && !JSON.stringify(out).includes("SECRET123"), JSON.stringify(out));
  const nested = sanitizePayload({ a: { url: "https://x.test/?k=SECRET123" } }) as any;
  check("12 url imbricat sanitizat", !JSON.stringify(nested).includes("SECRET123"),
    JSON.stringify(nested));
}

// 3. confidence explicit 0.8 == omis (default 0.8) la retry idempotent
{
  const core = freshCore(tmp("pi10-conf-"));
  const a = core.proposeMemory({ text: "Fapt de test încredere", confidence: 0.8, operation_id: "op-pi10-conf" });
  let b: any = null, err = "";
  try { b = core.proposeMemory({ text: "Fapt de test încredere", operation_id: "op-pi10-conf" }); }
  catch (e) { err = String(e); }
  check("3 retry confidence omis = aceeași aprobare, fără conflict",
    !!b && b.approval.id === a.approval.id, err);
  let conflict = false;
  try { core.proposeMemory({ text: "Fapt de test încredere", confidence: 0.5, operation_id: "op-pi10-conf" }); }
  catch { conflict = true; }
  check("3 confidence diferit real = conflict păstrat", conflict);
  core.close();
}

// 1. provider necunoscut explicit = misiune error vizibilă, zero apel model
{
  const core = freshCore(tmp("pi10-prov-"));
  await core.runMission("[cloud:nu_exista] spune salut");
  for (let i = 0; i < 40 && core.missionState === "running"; i++) await sleep(50);
  check("1 misiune în error la provider necunoscut", core.missionState === "error",
    `${core.missionState} ${JSON.stringify(core.lastResult)}`);
  check("1 stopReason provider_selection_error",
    core.lastResult?.stopReason === "provider_selection_error",
    JSON.stringify(core.lastResult));
  check("1 zero apeluri model", core.tokens.model_calls === 0, String(core.tokens.model_calls));
  core.close();
}

// 10. aprobare expirată (expires_at trecut, timer neajuns) refuzată sincron
{
  const core = freshCore(tmp("pi10-exp-"), 0);
  const ap = core.proposeJob("job test", "fă ceva", 60, "op-pi10-exp");
  // decide în același tick: timerul de 0ms nu a apucat să ruleze
  const d = core.decideApproval(ap.id, ap.digest, "approve");
  check("10 decide după expires_at = refuz, nu aprobare",
    !d.ok, JSON.stringify(d));
  check("10 jobul expirat nu e creat",
    !core.features.jobs().some((j: any) => j.title === "job test"));
  core.close();
}

// 9. events_integrity fals persistă peste restart (nu auto-vindecare mută)
{
  const dir = tmp("pi10-ev-");
  let core = freshCore(dir);
  core.proposeMemory({ text: "Fapt pentru checkpoint", operation_id: "op-pi10-ev" });
  core.close();
  const statePath = join(dir, "state.json");
  const st = JSON.parse(readFileSync(statePath, "utf8"));
  st.events_checkpoint = { count: 9999, last_hash: "deadbeef" };
  writeFileSync(statePath, JSON.stringify(st, null, 1));
  core = freshCore(dir);
  check("9 boot1 integritate falsă detectată", core.eventsIntegrity.ok === false,
    JSON.stringify(core.eventsIntegrity));
  core.close();
  core = freshCore(dir);
  check("9 boot2 integritatea falsă persistă (nu ok fals)",
    core.eventsIntegrity.ok === false, JSON.stringify(core.eventsIntegrity));
  core.close();
}

// 11. update_publish approved+pending_exec blochează propunere mai mică
{
  const dir = tmp("pi10-upd-");
  let core = freshCore(dir);
  const releases = join(dir, "releases");
  mkdirSync(releases, { recursive: true });
  const apk = (seed: number) => {
    const b = new Uint8Array(4096);
    b.set([0x50, 0x4b, 0x03, 0x04]);
    for (let i = 4; i < b.length; i++) b[i] = (seed * 31 + i * 7) % 251;
    return b;
  };
  writeFileSync(join(releases, "hades-0.7.0.apk"), apk(7));
  writeFileSync(join(releases, "hades-0.5.0.apk"), apk(5));
  const prop = core.proposeUpdatePublish({ version: "0.7.0", versionCode: 7, changelog: "v7" });
  core.close();
  const statePath = join(dir, "state.json");
  const st = JSON.parse(readFileSync(statePath, "utf8"));
  const a = (st.approvals ?? []).find((x: any) => x.id === prop.approval.id);
  check("11 setup aprobare în state", !!a, JSON.stringify(st.approvals?.length));
  a.status = "approved"; a.exec_state = "pending_exec";
  writeFileSync(statePath, JSON.stringify(st, null, 1));
  core = freshCore(dir); // fără resume(): pending_exec rămâne neexecutat
  let errCode = "";
  try { core.proposeUpdatePublish({ version: "0.5.0", versionCode: 5, changelog: "v5" }); }
  catch (e: any) { errCode = e?.code ?? String(e); }
  check("11 propunere v5 sub pending_exec v7 = DOWNGRADE_REFUSED",
    errCode === "DOWNGRADE_REFUSED", errCode || "acceptată");
  core.close();
}

console.log(`pi10-core: ${passed} trecute, ${failed} picate`);
process.exit(failed ? 1 : 0);
