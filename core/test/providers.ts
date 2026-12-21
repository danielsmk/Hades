#!/usr/bin/env bun
/**
 * Held-out felie 1: multi-provider creier (src/providers.ts), fără rețea
 * reală și fără secrete reale — fetch injectat, cheie canary falsă.
 */
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadProvidersConfig, makeCallModel, makeFallbackCallModel, providerStatus,
  ProviderBudgetTracker, redactSecrets, runWithFallback, selectProvider,
  type FetchFn, type ProviderConfig,
} from "../src/providers.ts";
import type { Message } from "../src/loop.ts";

let passed = 0, failed = 0;
const check = (name: string, cond: boolean, detail = "") => {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${detail}`); }
};
const throws = async (fn: () => unknown): Promise<Error | null> => {
  try { await fn(); return null; } catch (e) { return e as Error; }
};

const CANARY = "sk-canary-FAKE-1234567890";
const dir = mkdtempSync(join(tmpdir(), "meow-providers-"));
const writeCfg = (name: string, data: unknown, mode = 0o600) => {
  const p = join(dir, name);
  writeFileSync(p, JSON.stringify(data), { mode });
  chmodSync(p, mode);
  return p;
};
const base = [
  { id: "local-llm", kind: "local", baseUrl: "http://127.0.0.1:8081/v1",
    model: "heretic-9b", contextTokens: 32768, budgetDailyTokens: 0, enabled: true },
  { id: "deepseek", kind: "cloud", baseUrl: "https://api.deepseek.example/v1",
    model: "deepseek-chat", apiKeyEnv: "DEEPSEEK_API_KEY",
    contextTokens: 131072, budgetDailyTokens: 1000, enabled: true },
  { id: "groq", kind: "cloud", baseUrl: "https://api.groq.example/v1",
    model: "llama-x", apiKeyEnv: "GROQ_API_KEY",
    contextTokens: 131072, budgetDailyTokens: 500, enabled: true },
];

// ─── Config 0600 / refuzuri ───
const providers = loadProvidersConfig(writeCfg("providers.json", { providers: base }));
check("config 0600 se încarcă (3 provideri)", providers.length === 3);
check("config încărcat nu conține cheia canary",
  !JSON.stringify(providers).includes(CANARY));
const err644 = await throws(() =>
  loadProvidersConfig(writeCfg("wide.json", base, 0o644)));
check("config 0644 refuzat", !!err644 && /0600/.test(err644.message), err644?.message);
const errInline = await throws(() => loadProvidersConfig(writeCfg("inline.json",
  [{ ...base[1], apiKey: CANARY }])));
check("cheie inline în JSON refuzată, fără canary în eroare",
  !!errInline && !errInline.message.includes(CANARY), errInline?.message);
const errHttp = await throws(() => loadProvidersConfig(writeCfg("http.json",
  [{ ...base[1], baseUrl: "http://api.deepseek.example/v1" }])));
check("cloud pe http refuzat", !!errHttp && /https/.test(errHttp.message));
const keyFile = join(dir, "key.txt");
writeFileSync(keyFile, CANARY + "\n", { mode: 0o644 }); chmodSync(keyFile, 0o644);
const errKeyMode = await throws(() => loadProvidersConfig(writeCfg("keyfile.json",
  [{ ...base[1], apiKeyEnv: undefined, apiKeyFile: "key.txt" }])));
check("apiKeyFile 0644 refuzat", !!errKeyMode && /0600/.test(errKeyMode.message));
chmodSync(keyFile, 0o600);
const viaFile = loadProvidersConfig(writeCfg("keyfile-ok.json",
  [{ ...base[1], apiKeyEnv: undefined, apiKeyFile: "key.txt" }]));
check("apiKeyFile 0600 acceptat, cale rezolvată, fără valoare",
  viaFile[0]!.apiKeyFile === keyFile && !JSON.stringify(viaFile).includes(CANARY));

// ─── Selecție ───
const def = selectProvider("scrie un rezumat", providers);
check("implicit local", def.provider.id === "local-llm" && !def.explicit
  && def.chain.every((p) => p.kind === "local"));
const cloud = selectProvider("[cloud:deepseek] scrie un rezumat", providers);
check("[cloud:deepseek] explicit + prefix tăiat",
  cloud.provider.id === "deepseek" && cloud.explicit
  && cloud.cleanedText === "scrie un rezumat"
  && cloud.chain.map((p) => p.id).join(",") === "deepseek,local-llm,groq");
const localPre = selectProvider("[local] scrie", providers);
check("[local] explicit, lanț doar local",
  localPre.provider.id === "local-llm"
  && localPre.chain.every((p) => p.kind === "local"));
const structured = selectProvider("scrie", providers, { providerId: "groq" });
check("opțiune structurată providerId", structured.provider.id === "groq");
for (const tier of ["confidential", "secret"] as const) {
  const sel = selectProvider("[cloud:deepseek] rezumă memoria", providers, { tier });
  check(`tier ${tier} → cloud refuzat, 0 cloud în lanț, motiv numit`,
    sel.cloudRefused && sel.provider.kind === "local"
    && sel.chain.every((p) => p.kind === "local")
    && sel.reason.includes(tier));
}
const internal = selectProvider("[cloud] scrie", providers, { tier: "internal" });
check("tier internal permite cloud explicit", internal.provider.id === "deepseek");
const errUnknown = await throws(() => selectProvider("[cloud:nope] x", providers));
check("provider explicit necunoscut = eroare, nu fallback tăcut", !!errUnknown);
const cloudOnly = providers.filter((p) => p.kind === "cloud");
const errNoLocal = await throws(() => selectProvider("scrie", cloudOnly));
check("fără local nu cade tăcut pe cloud", !!errNoLocal);
const errTierNoLocal = await throws(() =>
  selectProvider("[cloud] x", cloudOnly, { tier: "secret" }));
check("secret fără local = blocat (fail-closed)", !!errTierNoLocal);

// ─── Buget zilnic ───
const day1 = new Date(2026, 11, 20, 10, 0, 0);
const day2 = new Date(2026, 11, 21, 10, 0, 0);
const budgets = new ProviderBudgetTracker(() => day1);
const deepseek = providers.find((p) => p.id === "deepseek")!;
budgets.record("deepseek", 900, day1);
check("buget: folosit/restant",
  budgets.usedToday("deepseek", day1) === 900
  && budgets.remaining(deepseek, day1) === 100);
budgets.record("deepseek", 100, day1);
check("buget atins = epuizat", budgets.isExhausted(deepseek, day1));
const errBudget = await throws(() => budgets.assertAvailable(deepseek, day1));
check("buget depășit blocat cu eroare numită",
  !!errBudget && /buget zilnic/.test(errBudget.message));
check("reset pe zi nouă", budgets.usedToday("deepseek", day2) === 0
  && !budgets.isExhausted(deepseek, day2));
const snap = budgets.snapshot();
const restored = new ProviderBudgetTracker(() => day1);
restored.restore(snap);
check("snapshot/restore buget", restored.usedToday("deepseek", day1) === 1000);
const selBudget = selectProvider("[cloud:deepseek] x", providers,
  { budgets, now: day1 });
check("selecția sare providerul epuizat, cu motiv",
  selBudget.provider.id === "local-llm" && /buget/.test(selBudget.reason),
  selBudget.reason);
check("buget 0 = fără plafon (local)",
  budgets.remaining(providers[0]!, day1) === null
  && !budgets.isExhausted(providers[0]!, day1));

// ─── Status fără chei ───
process.env.DEEPSEEK_API_KEY = CANARY;
const status = providerStatus(providers, budgets, day1);
check("status: id/kind/model/enabled/buget, 0 cheie canary",
  status.length === 3 && status[1]!.id === "deepseek"
  && status[1]!.budgetUsedToday === 1000
  && status[1]!.budgetRemainingToday === 0
  && status[1]!.hasApiKeySource === true
  && !JSON.stringify(status).includes(CANARY));
check("redactSecrets scoate Bearer + sk- + canary exact",
  !redactSecrets(`Authorization: Bearer ${CANARY} ${CANARY}`, [CANARY]).includes(CANARY));

// ─── CallModel mock OpenAI-compatible ───
const msgs: Message[] = [{ role: "user", content: "salut" }];
const callOpts = {
  tools: [], signal: new AbortController().signal, maxTokens: 64,
  callbacks: { onToken: (_: string) => {}, onReasoning: (_: string) => {},
    onToolCallBegin: (_i: string, _n: string) => {},
    onToolCallDelta: (_i: string, _a: string) => {} },
};
const jsonRes = (body: unknown, statusCode = 200) => ({
  ok: statusCode < 300, status: statusCode,
  headers: { get: (_: string) => "application/json" },
  text: async () => JSON.stringify(body),
  json: async () => body, body: null,
});

let seenUrl = "", seenInit: { headers: Record<string, string>; body: string } | null = null;
const fetchOk: FetchFn = async (url, init) => {
  seenUrl = url; seenInit = init;
  return jsonRes({
    choices: [{ message: { content: "bună", tool_calls: [
      { id: "c1", function: { name: "list_files", arguments: "{\"path\":\".\"}" } }] },
      finish_reason: "tool_calls" }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  });
};
const callBudgets = new ProviderBudgetTracker(() => day1);
const r1 = await makeCallModel(deepseek, fetchOk,
  { env: { DEEPSEEK_API_KEY: CANARY }, budgets: callBudgets, now: day1 })(msgs, callOpts);
check("call mock: URL /chat/completions + model corect",
  seenUrl === "https://api.deepseek.example/v1/chat/completions"
  && JSON.parse(seenInit!.body).model === "deepseek-chat");
check("call mock: Authorization doar în header",
  seenInit!.headers.Authorization === `Bearer ${CANARY}`
  && !seenInit!.body.includes(CANARY));
check("call mock: text/toolCalls/usage mapate CallModelResult",
  r1.text === "bună" && r1.toolCalls[0]!.name === "list_files"
  && (r1.toolCalls[0]!.arguments as { path: string }).path === "."
  && r1.usage.totalTokens === 15 && r1.finishReason === "tool_calls");
check("call mock: bugetul a înregistrat usage-ul",
  callBudgets.usedToday("deepseek", day1) === 15);

// Streaming SSE cu tool call fragmentat
const sse = [
  'data: {"choices":[{"delta":{"content":"bu"},"finish_reason":null}]}',
  'data: {"choices":[{"delta":{"content":"nă","tool_calls":[{"index":0,"id":"c9","function":{"name":"final_answer","arguments":"{\\"answer\\":"}}]},"finish_reason":null}]}',
  'data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"gata\\"}"}}]},"finish_reason":"tool_calls"}]}',
  'data: {"choices":[],"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}',
  "data: [DONE]", "",
].join("\n");
const tokens: string[] = [];
const fetchSse: FetchFn = async () => ({
  ok: true, status: 200,
  headers: { get: (_: string) => "text/event-stream" },
  text: async () => sse, json: async () => ({}),
  body: new Response(sse).body,
});
const r2 = await makeCallModel(providers[0]!, fetchSse)(msgs, {
  ...callOpts,
  callbacks: { ...callOpts.callbacks, onToken: (d: string) => tokens.push(d) },
});
check("streaming SSE: text + callback + tool fragmentat + usage",
  r2.text === "bună" && tokens.join("") === "bună"
  && r2.toolCalls[0]!.name === "final_answer"
  && (r2.toolCalls[0]!.arguments as { answer: string }).answer === "gata"
  && r2.usage.totalTokens === 5);

// Erori fără cheie (body-ul ecouă canary — nu trebuie citit în eroare)
const fetch500: FetchFn = async () => jsonRes({ error: `echo ${CANARY}` }, 500);
const err500 = await throws(() => makeCallModel(deepseek, fetch500,
  { env: { DEEPSEEK_API_KEY: CANARY } })(msgs, callOpts));
check("HTTP 500: eroare cu status, cheia absentă",
  !!err500 && (err500 as { status?: number }).status === 500
  && !err500.message.includes(CANARY), err500?.message);
const fetchBoom: FetchFn = async () => { throw new Error(`boom ${CANARY}`); };
const errNet = await throws(() => makeCallModel(deepseek, fetchBoom,
  { env: { DEEPSEEK_API_KEY: CANARY } })(msgs, callOpts));
check("eroare rețea: mesaj generic, cheia absentă",
  !!errNet && !errNet.message.includes(CANARY), errNet?.message);
const errMissing = await throws(() => makeCallModel(deepseek, fetchOk,
  { env: {} })(msgs, callOpts));
check("cheie env lipsă = eroare numită, fără valoare",
  !!errMissing && /DEEPSEEK_API_KEY/.test(errMissing.message));
// Buget epuizat blochează ÎNAINTE de fetch
let fetched = false;
const fetchSpy: FetchFn = async () => { fetched = true; return jsonRes({}); };
const errBlocked = await throws(() => makeCallModel(deepseek, fetchSpy,
  { env: { DEEPSEEK_API_KEY: CANARY }, budgets, now: day1 })(msgs, callOpts));
check("buget epuizat: blocat înainte de fetch",
  !!errBlocked && !fetched && /buget/.test(errBlocked.message));
// Cheie din fișier 0600 ajunge în header
let fileHeader = "";
const fetchFile: FetchFn = async (_u, init) => {
  fileHeader = init.headers.Authorization ?? "";
  return jsonRes({ choices: [{ message: { content: "ok" }, finish_reason: "stop" }] });
};
await makeCallModel(viaFile[0]!, fetchFile, { env: {} })(msgs, callOpts);
check("cheie din apiKeyFile 0600 în header", fileHeader === `Bearer ${CANARY}`);

// ─── Fallback injectat cu proveniență ───
const events: unknown[] = [];
const fb = await runWithFallback(cloud.chain, async (p) => {
  if (p.id === "deepseek") {
    const e = new Error(`HTTP 500 ${CANARY}`) as Error & { code: string; status: number };
    e.code = "http_500"; e.status = 500; throw e;
  }
  return `răspuns ${p.id}`;
}, { onFallback: (e) => events.push(e) });
check("fallback: trece la următorul din lanț",
  fb.provider.id === "local-llm" && fb.result === "răspuns local-llm");
check("fallback: proveniență {from,to,reason} fără cheie/conținut",
  fb.fallbacks.length === 1 && fb.fallbacks[0]!.from === "deepseek"
  && fb.fallbacks[0]!.to === "local-llm"
  && fb.fallbacks[0]!.reason === "http_500"
  && !JSON.stringify(events).includes(CANARY));
// makeFallbackCallModel cap-coadă: cloud 500 -> local ok
const fbEvents: string[] = [];
const fetchByHost: FetchFn = async (url) => url.includes("deepseek.example")
  ? jsonRes({ error: CANARY }, 503)
  : jsonRes({ choices: [{ message: { content: "local ok" }, finish_reason: "stop" }],
      usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
const r3 = await makeFallbackCallModel(cloud.chain, fetchByHost, {
  env: { DEEPSEEK_API_KEY: CANARY },
  onFallback: (e) => fbEvents.push(`${e.from}->${e.to}:${e.reason}`),
})(msgs, callOpts);
check("makeFallbackCallModel: cloud 503 → local, eveniment curat",
  r3.text === "local ok" && fbEvents.join() === "deepseek->local-llm:http_503"
  && !fbEvents.join().includes(CANARY));
// Abortul nu cade pe alt provider
let attempts = 0;
const errAbort = await throws(() => runWithFallback(cloud.chain, async () => {
  attempts++;
  const e = new Error("aborted"); e.name = "AbortError"; throw e;
}));
check("abort: fără fallback", !!errAbort && attempts === 1);
// Toți eșuează: ultima eroare, proveniența completă
const allFail: string[] = [];
const errAll = await throws(() => runWithFallback(cloud.chain, async (p) => {
  throw Object.assign(new Error("x"), { code: "network_error" });
}, { onFallback: (e) => allFail.push(`${e.from}->${e.to}`) }));
check("toți eșuează: eroare propagată + 2 evenimente pe lanț de 3",
  !!errAll && allFail.join(",") === "deepseek->local-llm,local-llm->groq");

delete process.env.DEEPSEEK_API_KEY;
rmSync(dir, { recursive: true, force: true });
console.log(`\nproviders: ${passed}/${passed + failed}`);
process.exit(failed ? 1 : 0);
