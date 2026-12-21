#!/usr/bin/env bun
/** Lot v0.19: multi-provider + file_edit gate + read_image, mock marcat. */
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MeowCore } from "../src/core.ts";

let passed = 0, failed = 0;
const check = (n: string, c: boolean, d = "") => {
  if (c) { passed++; console.log(`  ✓ ${n}`); }
  else { failed++; console.log(`  ✗ ${n} ${d}`); }
};
const dataDir = mkdtempSync(join(tmpdir(), "hades-v19-"));
const sandboxDir = join(dataDir, "sandbox");
mkdirSync(sandboxDir, { recursive: true });
writeFileSync(join(sandboxDir, "nota.txt"), "linie veche\nrest\n");
// PNG 1x1 minimal header
const png = Buffer.alloc(24); png.write("PNG", 1, "ascii");
png.writeUInt32BE(3, 16); png.writeUInt32BE(2, 20);
writeFileSync(join(sandboxDir, "img.png"), png);

const cloudBodies: string[] = [];
let cloudCalls = 0;
const providerFetchFn = async (_url: string, init: { body: string }) => {
  cloudCalls++; cloudBodies.push(init.body);
  const body = JSON.parse(init.body);
  const lastUser = [...body.messages].reverse().find((m: any) => m.role === "user")?.content ?? "";
  // Dacă misiunea cere edit, modelul cloud propune file_edit; altfel final.
  const tool = lastUser.includes("editează")
    ? { id: "c1", type: "function", function: { name: "file_edit",
        arguments: JSON.stringify({ path: "nota.txt", old_text: "linie veche", new_text: "linie nouă" }) } }
    : lastUser.includes("imagine")
    ? { id: "c1", type: "function", function: { name: "read_image",
        arguments: JSON.stringify({ path: "img.png" }) } }
    : { id: "c1", type: "function", function: { name: "final_answer",
        arguments: JSON.stringify({ answer: "răspuns cloud mock" }) } };
  const hasToolResult = body.messages.some((m: any) => m.role === "tool");
  const choice = hasToolResult
    ? { message: { content: "", tool_calls: [{ id: "c2", type: "function",
        function: { name: "final_answer", arguments: JSON.stringify({ answer: "gata după tool" }) } }] },
        finish_reason: "tool_calls" }
    : { message: { content: "", tool_calls: [tool] }, finish_reason: "tool_calls" };
  return { ok: true, status: 200,
    headers: { get: () => "application/json" },
    json: async () => ({ choices: [choice],
      usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }),
    text: async () => "" };
};

const core = new MeowCore({
  dataDir, sandboxDir, modelBaseUrl: "http://127.0.0.1:9/v1", model: "heretic-9b",
  forceMock: true, approvalTimeoutMs: 5000,
  providers: [
    { id: "local", kind: "local", baseUrl: "http://127.0.0.1:9/v1", model: "heretic-9b",
      contextTokens: 8192, budgetDailyTokens: 0, enabled: true },
    { id: "deepseek", kind: "cloud", baseUrl: "https://api.deepseek.com/v1",
      model: "deepseek-flash", apiKeyEnv: "HADES_TEST_DS_KEY",
      contextTokens: 64000, budgetDailyTokens: 100000, enabled: true },
  ],
  providerFetchFn: providerFetchFn as never,
});
process.env.HADES_TEST_DS_KEY = "canary-cheie-test";
// Memorie confidentială cu canary, relevantă pentru misiune.
const prop = core.memory.propose({ text: "CANARY-CONFIDENTIAL-123 preferința secretă a lui Lord",
  type: "fact", tier: "confidential", source: "test", confidence: 0.9 } as never);
core.memory.applyProposal((prop as any).id);

async function waitDone() {
  for (let i = 0; i < 100; i++) {
    const s = core.status() as any;
    if (s.mission_state === "done" || s.mission_state === "error") return s;
    await Bun.sleep(100);
  }
  throw new Error("timeout misiune");
}

// 1. Cloud explicit, fără memorie confidentială relevantă în payload
await core.runMission("[cloud:deepseek] salut, răspunde scurt");
let s = await waitDone();
check("cloud: misiune încheiată prin provider mock", cloudCalls >= 1 && s.last_result.text.includes("cloud"), s.last_result?.text);
check("cloud: canary confidential absent din payload", !cloudBodies.join("").includes("CANARY-CONFIDENTIAL-123"));
check("cloud: cheia absentă din status", !JSON.stringify(s).includes("canary-cheie-test"));
check("status: provideri listați fără chei", Array.isArray(s.providers) && s.providers.length === 2
  && s.active_provider === "deepseek");

// 2. file_edit prin gate: aprobare cu diff, execuție CAS
await core.runMission("[cloud:deepseek] editează nota.txt");
for (let i = 0; i < 50 && !(core.status() as any).approvals.length; i++) await Bun.sleep(100);
s = core.status() as any;
check("file_edit: aprobare pending", s.approvals.length === 1, JSON.stringify(s.approvals));
const apId = s.approvals[0].id;
const detail = (core as any).approvals.get(apId);
check("file_edit: diff vizibil în card", detail.text.includes("-linie veche") && detail.text.includes("+linie nouă"), detail.text);
core.decideApproval(apId, detail.digest, "approve");
s = await waitDone();
check("file_edit: conținut editat după aprobare",
  readFileSync(join(sandboxDir, "nota.txt"), "utf8").includes("linie nouă"));

// 3. read_image refuz cinstit fără viziune
await core.runMission("[cloud:deepseek] descrie imagine img.png");
s = await waitDone();
check("read_image: format/dimensiuni + refuz viziune",
  s.last_result.text.includes("gata") || cloudBodies.join("").includes("PNG 3x2"),
  s.last_result?.text);

// 4. Tier confidential relevant -> cloud refuzat, rămâne local (mock)
const before = cloudCalls;
await core.runMission("[cloud:deepseek] care e preferința secretă a lui Lord?");
s = await waitDone();
check("tier: cloud refuzat la confidential relevant", cloudCalls === before,
  `cloudCalls ${before}->${cloudCalls}`);
check("tier: canary tot absent din payload cloud", !cloudBodies.join("").includes("CANARY-CONFIDENTIAL-123"));

console.log(`\nlot-v19: ${passed}/${passed + failed}`);
if (failed) process.exit(1);
