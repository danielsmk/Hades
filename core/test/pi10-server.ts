#!/usr/bin/env bun
/** Patch 10 — grup server: 2 SSE revocat tăiat, 8 anchored fără approve = 403. */
import { mkdtempSync, mkdirSync } from "node:fs";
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

const dataDir = mkdtempSync(join(tmpdir(), "pi10-srv-"));
const sandboxDir = join(dataDir, "sandbox");
mkdirSync(sandboxDir, { recursive: true });
const core = new MeowCore({
  dataDir, sandboxDir, modelBaseUrl: "http://127.0.0.1:9/v1",
  model: "heretic-9b", forceMock: true, approvalTimeoutMs: 60_000,
});
const server = startServer(core, "127.0.0.1", 0);
const base = `http://127.0.0.1:${server.port}`;

// 8. anchored:true de la device read+propose (fără approve) = 403 explicit
{
  const dev = core.devices.createDevice("proposer", "local", ["read", "propose"]);
  const r = await fetch(`${base}/memory/propose`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-hades-token": dev.token },
    body: JSON.stringify({ text: "Fapt ancorat cerut fără drept", anchored: true }),
  });
  const body = await r.json().catch(() => ({})) as any;
  check("8 anchored fără approve = 403", r.status === 403, `${r.status} ${JSON.stringify(body)}`);
  check("8 zero propuneri create la refuz",
    !core.memory.proposals().some((p: any) => p.text?.includes("ancorat cerut")));
  const r2 = await fetch(`${base}/memory/propose`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-hades-token": dev.token },
    body: JSON.stringify({ text: "Fapt neancorat normal", anchored: false }),
  });
  check("8 propunere normală fără anchored rămâne 202", r2.status === 202, String(r2.status));
}

// 2. stream SSE al device-ului revocat nu mai primește evenimente
{
  const dev = core.devices.createDevice("streamer", "local", ["read"]);
  const resp = await fetch(`${base}/stream`, { headers: { "x-hades-token": dev.token } });
  check("2 stream pornește autentificat", resp.status === 200, String(resp.status));
  const reader = resp.body!.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let closed = false;
  const reading = (async () => {
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) { closed = true; break; }
        buf += dec.decode(value, { stream: true });
      }
    } catch { closed = true; }
  })();
  await sleep(150); // hello + replay primite
  buf = ""; // de aici contează doar evenimentele de după revocare
  core.devices.revoke(dev.device_id);
  core.proposeMemory({ text: "Eveniment după revocare", operation_id: "op-pi10-sse" });
  await Promise.race([reading, sleep(2500)]);
  check("2 niciun eveniment după revocare",
    !buf.includes("approval_created"), buf.slice(0, 300));
  check("2 stream închis după revocare", closed);
  await reader.cancel().catch(() => {});
}

server.stop(true);
core.close();
console.log(`pi10-server: ${passed} trecute, ${failed} picate`);
process.exit(failed ? 1 : 0);
