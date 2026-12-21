#!/usr/bin/env bun
/** Patch 10 — grup auth: 7 last_seen separat de devices.json +
 * mutațiile (revoke/rotate) citesc stare proaspătă, nu resurrectează. */
import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeviceStore } from "../src/auth.ts";

let passed = 0, failed = 0;
const check = (name: string, cond: boolean, detail = "") => {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${detail}`); }
};

const dir = mkdtempSync(join(tmpdir(), "pi10-auth-"));
const s1 = new DeviceStore(dir);
const d1 = s1.createDevice("unu", "local", ["read"]);
const d2 = s1.createDevice("doi", "local", ["read"]);
const s2 = new DeviceStore(dir); // instanță cu stare încărcată acum

// authenticate actualizează last_seen fără să rescrie devices.json
const before = readFileSync(join(dir, "devices.json"), "utf8");
const auth = s1.authenticate(d1.token);
check("7 authenticate reușește", auth?.id === d1.device_id);
const after = readFileSync(join(dir, "devices.json"), "utf8");
check("7 devices.json neschimbat de last_seen", before === after);
check("7 last_seen vizibil în list()",
  !!s1.list().find((d) => d.id === d1.device_id)?.last_seen);
check("7 last_seen persistat separat (devices-seen.json)",
  existsSync(join(dir, "devices-seen.json")));

// instanță stale nu resurrectează revocarea făcută de alta
s1.revoke(d1.device_id);
s2.revoke(d2.device_id); // s2 a încărcat înainte de revocarea lui d1
const file = JSON.parse(readFileSync(join(dir, "devices.json"), "utf8"));
const devs = file.devices ?? file;
check("7 ambele revocări supraviețuiesc (fără resurrectare)",
  devs.find((d: any) => d.id === d1.device_id)?.revoked === true
  && devs.find((d: any) => d.id === d2.device_id)?.revoked === true,
  JSON.stringify(devs.map((d: any) => [d.id, d.revoked])));
check("7 token revocat refuzat de instanță proaspătă",
  new DeviceStore(dir).authenticate(d1.token) === null);

console.log(`pi10-auth: ${passed} trecute, ${failed} picate`);
process.exit(failed ? 1 : 0);
