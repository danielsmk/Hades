// Teste pentru cele 5 schimbari pi25-a.
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
const httpSpec: string = "node:http";
const cpSpec: string = "node:child_process";
const { createServer } = await import(httpSpec);
const { spawn } = await import(cpSpec);
import { EffectJournal } from "../src/effect-journal.ts";
import { parseCoreEvent } from "../src/event-guard.ts";
import { OAuthStateStore, STATE_TTL_MS } from "../src/connector-calendar.ts";
import { runSotaLoop } from "../src/loop.ts";

let passed = 0, failed = 0;
const check = (name: string, cond: boolean, detail = "") => {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${detail}`); }
};
const dir = (p: string) => mkdtempSync(join(tmpdir(), p));

// ─── 1. effect-journal: rezultat trunchiat nu se rejuca ca complet ───
{
  const d = dir("pi25-ej-");
  const j = new EffectJournal(d);
  let runs = 0;
  const long = "L".repeat(650);
  const r1 = await j.executeOnce(
    { approvalId: "long1", tool: "create_artifact", argsHash: "h1" },
    async () => { runs++; return long; },
  );
  check("1 primul efect ruleaza si e completed", runs === 1 && r1.state === "completed", JSON.stringify(r1));
  const e1 = j.get("long1") as any;
  check("1 result_truncated persistat true si rezultatul are 500",
    e1?.result_truncated === true && e1?.result?.length === 500,
    JSON.stringify({ flag: e1?.result_truncated, len: e1?.result?.length }));

  // reincarcare de pe disc: validatorul accepta flag-ul persistat
  const j2 = new EffectJournal(d);
  const r2 = await j2.executeOnce(
    { approvalId: "long1", tool: "create_artifact", argsHash: "h1" },
    async () => { runs++; return long; },
  );
  check("1 replay trunchiat = uncertain replayed fara result si fara efect nou",
    runs === 1 && r2.state === "uncertain" && r2.replayed === true && r2.result === undefined,
    JSON.stringify({ runs, r2 }));

  // rezultat scurt: replay rămâne completed cu result
  const j3 = new EffectJournal(dir("pi25-ej-short-"));
  await j3.executeOnce(
    { approvalId: "short1", tool: "create_artifact", argsHash: "h1" },
    async () => "ok-scurt",
  );
  const sr = await j3.executeOnce(
    { approvalId: "short1", tool: "create_artifact", argsHash: "h1" },
    async () => "altceva",
  );
  check("1 replay netrunchiat = completed cu result",
    sr.state === "completed" && sr.result === "ok-scurt" && sr.replayed === true,
    JSON.stringify(sr));

  // intrare legacy fara flag: comportamentul actual
  const dl = dir("pi25-ej-legacy-");
  const legacy = {
    entries: {
      leg1: {
        approval_id: "leg1", tool: "create_artifact", args_hash: "h1",
        state: "completed", result: "legacy-result",
        created_at: "2026-01-01T00:00:00.000Z", updated_at: "2026-01-01T00:00:00.000Z",
      },
    },
  };
  writeFileSync(join(dl, "effect-journal.json"), JSON.stringify(legacy));
  const jl = new EffectJournal(dl);
  let legacyRuns = 0;
  const lr = await jl.executeOnce(
    { approvalId: "leg1", tool: "create_artifact", argsHash: "h1" },
    async () => { legacyRuns++; return "nou"; },
  );
  check("1 intrare legacy fara flag = replay completed cu result",
    legacyRuns === 0 && lr.state === "completed" && lr.result === "legacy-result" && lr.replayed === true,
    JSON.stringify({ legacyRuns, lr }));
}

// ─── 2. event-guard: mission_id/caused_by goale respinse, null valid ───
{
  const base = {
    seq: 1, ts: "2026-12-21T16:00:00.000Z", type: "t",
    prev_hash: "G", hash: "h", payload: {},
  };
  const parse = (extra: Record<string, unknown>) =>
    parseCoreEvent(JSON.stringify({ ...base, mission_id: null, caused_by: null, ...extra }));

  const m = parse({ mission_id: "" });
  check("2 mission_id gol respins cu invalid_mission_id",
    m.ok === false && m.reason === "invalid_mission_id", JSON.stringify(m));
  const c = parse({ caused_by: "" });
  check("2 caused_by gol respins cu invalid_caused_by",
    c.ok === false && c.reason === "invalid_caused_by", JSON.stringify(c));
  const nul = parse({ mission_id: null, caused_by: null });
  check("2 null/null ramane valid", nul.ok === true, JSON.stringify(nul));
  const plin = parse({ mission_id: "m1", caused_by: "c1" });
  check("2 string non-gol ramane valid", plin.ok === true, JSON.stringify(plin));
}

// ─── 3. connector-calendar: issue() curata intrarile expirate ───
{
  let now = 1_000_000;
  const store = new OAuthStateStore(() => now);
  const input = {
    device_id: "dev-1", code_verifier: "verifier",
    redirect_uri: "http://127.0.0.1:8917/cb", allow_cloud: false,
  };
  store.issue(input);
  check("3 o intrare pending dupa primul issue", store.size === 1, `size=${store.size}`);
  now += STATE_TTL_MS; // expires_at <= now (exact la limita)
  store.issue(input);
  check("3 issue curata intrarea expirata inainte de set", store.size === 1, `size=${store.size}`);
  now += 5 * 60_000; // inca o intrare vie; prima (abia emisa) nu e expirata
  store.issue(input);
  check("3 issue pastreaza intrarile inca valide", store.size === 2, `size=${store.size}`);
}

// ─── 4. mcp-memory: memory_propose valideaza tier present ───
{
  const requests: { path: string; body: any }[] = [];
  const server = createServer((req: any, res: any) => {
    let raw = "";
    req.on("data", (ch: any) => { raw += ch; });
    req.on("end", () => {
      requests.push({ path: String(req.url), body: raw ? JSON.parse(raw) : null });
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, approval: { id: `p-${requests.length}` } }));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as { port: number }).port;

  const cereri = [
    { id: 1, tier: undefined, text: "fapt fara tier" },
    { id: 2, tier: "Confidential", text: "fapt tier capitalizat" },
    { id: 3, tier: "secret", text: "fapt tier secret" },
    { id: 4, tier: "confidential", text: "fapt confidential" },
    { id: 5, tier: "internal", text: "fapt internal" },
  ];
  const input = cereri.map((c) => JSON.stringify({
    jsonrpc: "2.0", id: c.id, method: "tools/call",
    params: {
      name: "memory_propose",
      arguments: {
        text: c.text, type: "fact",
        ...(c.tier === undefined ? {} : { tier: c.tier }),
      },
    },
  })).join("\n") + "\n";

  const iesire = await new Promise<string>((resolve, reject) => {
    const copil = spawn(process.argv[0] ?? "bun", ["run", "src/mcp-memory.ts"], {
      cwd: (process as any).cwd(),
      env: {
        ...process.env,
        HADES_CORE_URL: `http://127.0.0.1:${port}`,
        HADES_TOKEN: "test-token",
        HADES_TOKEN_FILE: "",
      },
    });
    let out = "", err = "";
    copil.stdout.on("data", (d: any) => { out += d; });
    copil.stderr.on("data", (d: any) => { err += d; });
    copil.on("error", reject);
    copil.on("close", () => resolve(out || err));
    copil.stdin.write(input);
    copil.stdin.end();
  });

  server.close();

  const raspunsuri = new Map<number, any>();
  for (const line of iesire.split("\n")) {
    const t = line.trim();
    if (!t.startsWith("{")) continue;
    try { const r = JSON.parse(t); raspunsuri.set(r.id, r); } catch { /* linie straina */ }
  }
  const textDe = (id: number) =>
    String(raspunsuri.get(id)?.result?.content?.[0]?.text ?? "");
  const eEroare = (id: number) => raspunsuri.get(id)?.result?.isError === true;

  check("4 toate cele 5 cereri primesc raspuns JSON-RPC", raspunsuri.size === 5,
    `size=${raspunsuri.size} iesire=${iesire.slice(0, 300)}`);
  check("4 tier absent = internal trimis la core",
    !eEroare(1) && requests[0]?.body?.tier === "internal",
    JSON.stringify(requests[0]));
  check("4 tier Confidential = eroare",
    eEroare(2) && textDe(2).length > 0, JSON.stringify(raspunsuri.get(2)));
  check("4 tier secret = eroare",
    eEroare(3) && textDe(3).length > 0, JSON.stringify(raspunsuri.get(3)));
  check("4 tier invalid nu trimite nimic la core (3 requesturi din 5)",
    requests.length === 3, `requests=${requests.length} ${JSON.stringify(requests.map((r) => r.body?.tier))}`);
  check("4 tier confidential valid trimis confidential",
    !eEroare(4) && requests[1]?.body?.tier === "confidential",
    JSON.stringify(requests[1]));
  check("4 tier internal valid trimis internal",
    !eEroare(5) && requests[2]?.body?.tier === "internal",
    JSON.stringify(requests[2]));
}

// ─── 5. loop stateBuild: sumarul de compactare ajunge la model ───
{
  const SUMAR = "SUMAR_COMPACTARE_UNIC_PI25";
  const SISTEM = "SISTEM_ORIGINAL_PI25";
  const vazute: any[][] = [];
  const model = {
    name: "m1", charsPerToken: 4, maxContextTokens: 100000,
    callModel: async (messages: any[]) => {
      vazute.push(messages.map((m) => ({ ...m })));
      return {
        text: "gata",
        toolCalls: [{ id: "1", name: "final_answer", arguments: { answer: "gata" } }],
        finishReason: "tool_calls",
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2 },
      };
    },
  };
  const compaction = {
    settings: { keepRecentTokens: 1, reserveTokens: 1 },
    shouldCompact: () => true,
    prepare: (entries: any[]) => ({
      firstKeptEntryId: entries[entries.length - 1].id,
      messagesToSummarize: [],
      turnPrefixMessages: [],
      isSplitTurn: false,
      tokensBefore: 100,
      fileOps: { readFiles: [], modifiedFiles: [] },
      settings: { keepRecentTokens: 1, reserveTokens: 1 },
    }),
    generateSummary: async (prep: any) => ({
      summary: SUMAR,
      firstKeptEntryId: prep.firstKeptEntryId,
      tokensBefore: 100,
      fileOps: { readFiles: [], modifiedFiles: [] },
    }),
  };
  const deps: any = {
    models: [model], cwd: "/tmp", systemPrompt: SISTEM,
    bus: { emit() {}, subscribe() { return () => {}; } },
    toolExecutor: async () => ({ output: "", isError: false, durationMs: 0 }),
    toolRegistry: { get: () => undefined, list: () => [] },
    toolSelector: { selectTools: async () => [], alwaysAvailable: () => [] },
    compaction,
    budget: {
      limit: 1e9, used: 0, remaining: 1e9, exhausted: false, warningLevel: "normal",
      consume() {}, estimate: () => 1,
    },
    permissionGate: { check: async () => ({ allowed: true }) },
    recovery: { classifyError: () => ({ classification: "retryable", retryDelayMs: 0 }) },
  };

  await runSotaLoop(deps, "intrebare-pi25");
  const mesaje = vazute[0] ?? [];
  const systeme = mesaje.filter((m) => m.role === "system");
  const systemText = String(systeme[0]?.content ?? "");
  check("5 un singur mesaj system (fara duplicare)",
    systeme.length === 1, JSON.stringify(mesaje.map((m) => m.role)));
  check("5 systemul original e pastrat",
    systemText.includes(SISTEM), systemText.slice(0, 200));
  check("5 sumarul de compactare ajunge la model o singura data",
    systemText.split(SUMAR).length - 1 === 1, systemText.slice(0, 500));
  check("5 mesajul user e pastrat dupa compactare",
    mesaje.some((m) => m.role === "user" && String(m.content).includes("intrebare-pi25")),
    JSON.stringify(mesaje.map((m) => [m.role, String(m.content).slice(0, 40)])));
}

console.log(`pi25-a: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
