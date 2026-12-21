/**
 * providers.ts — multi-provider creier (felie 1 lot Hades, 2026-12-20).
 *
 * Modul pur/testabil, NEcablat în core/server/index (integrarea e a
 * coordonatorului). Invariante:
 * - Cheile vin DOAR din env (apiKeyEnv) sau fișier 0600 (apiKeyFile),
 *   rezolvate leneș la apel; nu stau în config/status/log/erori.
 *   Authorization trăiește doar în header-ul fetch-ului.
 * - Implicit local. Cloud doar explicit ([cloud:id], [cloud] sau opțiune
 *   structurată). Tier confidential/secret => cloud refuzat, lanț local.
 * - Fallback nu escaladează niciodată local -> cloud (conținutul nu pleacă
 *   afară fără cerere explicită); din cloud poate coborî spre local.
 * - Buget zilnic per provider (0 = fără plafon), reset pe zi locală.
 */
import { lstatSync, readFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import type {
  CallModel, CallModelResult, Message, ModelEntry, ToolCall, ToolDefinition,
} from "./loop.ts";
import type { MemoryTier } from "./memory.ts";

export type ProviderKind = "local" | "cloud";

export interface ProviderConfig {
  id: string;
  kind: ProviderKind;
  /** Fără slash final; cloud cere https, local poate fi http. */
  baseUrl: string;
  model: string;
  /** Numele variabilei de mediu cu cheia (valoarea nu se stochează). */
  apiKeyEnv?: string;
  /** Cale (absolută după load) spre fișier 0600 cu cheia. */
  apiKeyFile?: string;
  /** Cale JSON punctată în apiKeyFile (ex. "deepseek.key" în auth-ul pi). */
  apiKeyJsonPath?: string;
  supportsVision?: boolean;
  contextTokens: number;
  /** Plafon zilnic de tokeni; 0 = fără plafon. */
  budgetDailyTokens: number;
  enabled: boolean;
}

// ─── Erori sigure (fără chei, fără conținut, fără body de răspuns) ───

export class ProviderConfigError extends Error {
  readonly code = "provider_config";
  constructor(message: string) { super(message); this.name = "ProviderConfigError"; }
}
export class ProviderSelectionError extends Error {
  readonly code = "provider_selection";
  constructor(message: string) { super(message); this.name = "ProviderSelectionError"; }
}
export class ProviderBudgetError extends Error {
  readonly code = "budget_exceeded";
  constructor(readonly providerId: string, used: number, limit: number) {
    super(`provider ${providerId}: buget zilnic depășit (${used}/${limit} tokeni)`);
    this.name = "ProviderBudgetError";
  }
}
export class ProviderCallError extends Error {
  constructor(
    readonly providerId: string,
    readonly code: string,
    message: string,
    readonly status?: number,
  ) { super(message); this.name = "ProviderCallError"; }
}

/** Scoate secretele cunoscute + formele uzuale (Bearer, sk-…) dintr-un text. */
export function redactSecrets(text: string, secrets: string[] = []): string {
  let out = text;
  for (const s of secrets) if (s) out = out.split(s).join("[redactat]");
  return out
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [redactat]")
    .replace(/\bsk-[A-Za-z0-9_-]{8,}\b/g, "[redactat]")
    .replace(/("?(?:api[_-]?key|authorization|token)"?\s*[:=]\s*"?)[^"\s,}]+/gi, "$1[redactat]");
}

// ─── Config: JSON 0600, chei doar prin referință ───

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const ENV_RE = /^[A-Z_][A-Z0-9_]*$/;
const INLINE_SECRET_FIELDS = ["apiKey", "api_key", "key", "token", "secret", "authorization", "password"];

function assertPrivateFile(path: string, what: string): void {
  let st;
  try { st = lstatSync(path); }
  catch { throw new ProviderConfigError(`${what}: fișier inexistent (${path})`); }
  if (st.isSymbolicLink() || !st.isFile())
    throw new ProviderConfigError(`${what}: nu e fișier regulat, symlink refuzat (${path})`);
  const mode = st.mode & 0o777;
  if ((mode & 0o077) !== 0)
    throw new ProviderConfigError(
      `${what}: permisiuni 0${mode.toString(8)} prea largi, cer 0600 (${path})`);
}

function validateProvider(raw: unknown, index: number, configDir: string): ProviderConfig {
  const where = `providers[${index}]`;
  if (!raw || typeof raw !== "object" || Array.isArray(raw))
    throw new ProviderConfigError(`${where}: nu e obiect`);
  const r = raw as Record<string, unknown>;
  for (const f of INLINE_SECRET_FIELDS)
    if (f in r)
      throw new ProviderConfigError(
        `${where}: câmpul „${f}” inline e refuzat — cheia vine doar din apiKeyEnv/apiKeyFile`);
  const id = r.id, kind = r.kind, baseUrlRaw = r.baseUrl, model = r.model;
  if (typeof id !== "string" || !ID_RE.test(id))
    throw new ProviderConfigError(`${where}: id invalid`);
  if (kind !== "local" && kind !== "cloud")
    throw new ProviderConfigError(`${where} (${id}): kind trebuie local|cloud`);
  if (typeof model !== "string" || !model.trim())
    throw new ProviderConfigError(`${where} (${id}): model lipsă`);
  if (typeof baseUrlRaw !== "string" || !baseUrlRaw.trim())
    throw new ProviderConfigError(`${where} (${id}): baseUrl lipsă`);
  let url: URL;
  try { url = new URL(baseUrlRaw.trim()); }
  catch { throw new ProviderConfigError(`${where} (${id}): baseUrl invalid`); }
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new ProviderConfigError(`${where} (${id}): baseUrl trebuie http(s)`);
  if (kind === "cloud" && url.protocol !== "https:")
    throw new ProviderConfigError(`${where} (${id}): cloud cere https (cheia/conținutul nu pleacă pe http)`);
  if (url.username || url.password || url.search || url.hash)
    throw new ProviderConfigError(`${where} (${id}): baseUrl fără credențiale/query/fragment`);
  const contextTokens = r.contextTokens;
  if (!Number.isInteger(contextTokens) || (contextTokens as number) <= 0)
    throw new ProviderConfigError(`${where} (${id}): contextTokens trebuie întreg > 0`);
  const budgetDailyTokens = r.budgetDailyTokens ?? 0;
  if (!Number.isInteger(budgetDailyTokens) || (budgetDailyTokens as number) < 0)
    throw new ProviderConfigError(`${where} (${id}): budgetDailyTokens trebuie întreg >= 0 (0 = fără plafon)`);
  const enabled = r.enabled ?? true;
  if (typeof enabled !== "boolean")
    throw new ProviderConfigError(`${where} (${id}): enabled trebuie boolean`);
  const apiKeyEnv = r.apiKeyEnv, apiKeyFile = r.apiKeyFile;
  const apiKeyJsonPath = r.apiKeyJsonPath;
  if (apiKeyJsonPath !== undefined && (typeof apiKeyJsonPath !== "string" || !/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/.test(apiKeyJsonPath)))
    throw new ProviderConfigError(`${where} (${id}): apiKeyJsonPath invalid`);
  if (apiKeyJsonPath !== undefined && apiKeyFile === undefined)
    throw new ProviderConfigError(`${where} (${id}): apiKeyJsonPath cere apiKeyFile`);
  if (apiKeyEnv !== undefined && apiKeyFile !== undefined)
    throw new ProviderConfigError(`${where} (${id}): apiKeyEnv și apiKeyFile sunt mutual exclusive`);
  if (apiKeyEnv !== undefined && (typeof apiKeyEnv !== "string" || !ENV_RE.test(apiKeyEnv)))
    throw new ProviderConfigError(`${where} (${id}): apiKeyEnv invalid (nume de variabilă, nu valoare)`);
  let apiKeyFileAbs: string | undefined;
  if (apiKeyFile !== undefined) {
    if (typeof apiKeyFile !== "string" || !apiKeyFile.trim())
      throw new ProviderConfigError(`${where} (${id}): apiKeyFile invalid`);
    apiKeyFileAbs = isAbsolute(apiKeyFile) ? apiKeyFile : resolve(configDir, apiKeyFile);
    assertPrivateFile(apiKeyFileAbs, `${where} (${id}) apiKeyFile`);
  }
  if (kind === "cloud" && enabled && !apiKeyEnv && !apiKeyFileAbs)
    throw new ProviderConfigError(
      `${where} (${id}): cloud activ fără sursă de cheie (apiKeyEnv sau apiKeyFile)`);
  return {
    id, kind, model: model.trim(),
    baseUrl: url.toString().replace(/\/+$/, ""),
    ...(apiKeyEnv ? { apiKeyEnv: apiKeyEnv as string } : {}),
    ...(apiKeyFileAbs ? { apiKeyFile: apiKeyFileAbs } : {}),
    ...(apiKeyJsonPath ? { apiKeyJsonPath: apiKeyJsonPath as string } : {}),
    ...(r.supportsVision === true ? { supportsVision: true } : {}),
    contextTokens: contextTokens as number,
    budgetDailyTokens: budgetDailyTokens as number,
    enabled,
  };
}

/**
 * Citește config-ul de provideri dintr-un JSON 0600 (array sau
 * {providers:[...]}). Refuză permisiuni mai largi, symlink, chei inline.
 * Nu citește și nu returnează nicio valoare de cheie.
 */
export function loadProvidersConfig(path: string): ProviderConfig[] {
  assertPrivateFile(path, "config provideri");
  let parsed: unknown;
  try { parsed = JSON.parse(readFileSync(path, "utf8")); }
  catch { throw new ProviderConfigError(`config provideri: JSON invalid (${path})`); }
  const list = Array.isArray(parsed) ? parsed
    : (parsed as { providers?: unknown })?.providers;
  if (!Array.isArray(list) || list.length === 0)
    throw new ProviderConfigError("config provideri: listă goală/lipsă (array sau {providers:[...]})");
  const providers = list.map((raw, i) => validateProvider(raw, i, dirname(resolve(path))));
  const seen = new Set<string>();
  for (const p of providers) {
    if (seen.has(p.id)) throw new ProviderConfigError(`config provideri: id duplicat „${p.id}”`);
    seen.add(p.id);
  }
  return providers;
}

// ─── Buget zilnic ───

const dayKey = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export interface BudgetSnapshot { [providerId: string]: { day: string; used: number } }

/** Contor zilnic în memorie; snapshot/restore pentru persistența coordonatorului. */
export class ProviderBudgetTracker {
  private entries = new Map<string, { day: string; used: number }>();
  constructor(private nowFn: () => Date = () => new Date()) {}

  usedToday(providerId: string, now?: Date): number {
    const e = this.entries.get(providerId);
    return e && e.day === dayKey(now ?? this.nowFn()) ? e.used : 0;
  }
  /** null = fără plafon. */
  remaining(provider: ProviderConfig, now?: Date): number | null {
    if (provider.budgetDailyTokens <= 0) return null;
    return Math.max(0, provider.budgetDailyTokens - this.usedToday(provider.id, now));
  }
  isExhausted(provider: ProviderConfig, now?: Date): boolean {
    return provider.budgetDailyTokens > 0
      && this.usedToday(provider.id, now) >= provider.budgetDailyTokens;
  }
  assertAvailable(provider: ProviderConfig, now?: Date): void {
    if (this.isExhausted(provider, now))
      throw new ProviderBudgetError(
        provider.id, this.usedToday(provider.id, now), provider.budgetDailyTokens);
  }
  record(providerId: string, tokens: number, now?: Date): number {
    const day = dayKey(now ?? this.nowFn());
    const e = this.entries.get(providerId);
    // Apărare în adâncime: non-finit => 0, nu otrăvește contorul.
    const inc = Number.isFinite(tokens) ? Math.max(0, Math.floor(tokens)) : 0;
    const used = (e && e.day === day ? e.used : 0) + inc;
    this.entries.set(providerId, { day, used });
    return used;
  }
  snapshot(): BudgetSnapshot {
    return Object.fromEntries([...this.entries].map(([k, v]) => [k, { ...v }]));
  }
  restore(snap: BudgetSnapshot): void {
    this.entries.clear();
    for (const [id, v] of Object.entries(snap ?? {}))
      if (v && typeof v.day === "string" && Number.isFinite(v.used))
        this.entries.set(id, { day: v.day, used: Math.max(0, Math.floor(v.used)) });
  }
}

// ─── Selecție per misiune ───

export interface SelectOptions {
  /** Alegere structurată (bate prefixul din text). */
  providerId?: string;
  kind?: ProviderKind;
  /** Tier-ul memoriei din misiune; confidential/secret => cloud refuzat. */
  tier?: MemoryTier;
  budgets?: ProviderBudgetTracker;
  now?: Date;
}

export interface ProviderSelection {
  provider: ProviderConfig;
  /** Lanț de fallback ordonat, primul = provider; nu escaladează local->cloud. */
  chain: ProviderConfig[];
  /** Textul misiunii fără prefixul de rutare. */
  cleanedText: string;
  explicit: boolean;
  /** true când cloud a fost cerut dar tier-ul l-a refuzat. */
  cloudRefused: boolean;
  reason: string;
}

const PREFIX_RE = /^\s*\[(local|cloud)(?::([A-Za-z0-9][A-Za-z0-9._-]*))?\]\s*/i;

/**
 * Alege providerul misiunii. Implicit primul local activ. Prefix
 * „[cloud:deepseek]” / „[cloud]” / „[local]” / „[local:id]” la început
 * sau opțiune structurată. Tier confidential/secret refuză cloud-ul și
 * rămâne local, cu motiv. Fără local activ nu se cade tăcut pe cloud.
 */
export function selectProvider(
  mission: string | ({ text?: string } & SelectOptions),
  providers: ProviderConfig[],
  opts: SelectOptions = {},
): ProviderSelection {
  const fromMission = typeof mission === "string" ? {} : mission;
  const text = typeof mission === "string" ? mission : (mission.text ?? "");
  const o: SelectOptions = { ...fromMission, ...opts };
  const m = PREFIX_RE.exec(text);
  const cleanedText = m ? text.slice(m[0].length) : text;
  const prefixKind = m ? (m[1]!.toLowerCase() as ProviderKind) : undefined;
  const prefixId = m?.[2];
  const wantId = o.providerId ?? prefixId;
  const wantKind = o.kind ?? prefixKind;
  const explicit = Boolean(wantId || wantKind);
  const tierBlocksCloud = o.tier === "confidential" || o.tier === "secret";

  const enabled = providers.filter((p) => p.enabled);
  if (!enabled.length) throw new ProviderSelectionError("niciun provider activ");

  let cloudRefused = false;
  let reason: string;
  let candidates: ProviderConfig[];

  if (wantId) {
    const found = providers.find((p) => p.id === wantId);
    if (!found) throw new ProviderSelectionError(`provider necunoscut: ${wantId}`);
    if (!found.enabled) throw new ProviderSelectionError(`provider dezactivat: ${wantId}`);
    if (wantKind && found.kind !== wantKind)
      throw new ProviderSelectionError(
        `providerul ${wantId} e ${found.kind}, nu ${wantKind}`);
    if (found.kind === "cloud" && tierBlocksCloud) {
      cloudRefused = true;
      reason = `cloud refuzat: misiune cu memorie ${o.tier}; rămâne local`;
      candidates = enabled.filter((p) => p.kind === "local");
    } else {
      reason = `ales explicit: ${found.id}`;
      candidates = found.kind === "cloud"
        ? [found, ...enabled.filter((p) => p.id !== found.id)]
        : [found, ...enabled.filter((p) => p.kind === "local" && p.id !== found.id)];
    }
  } else if (wantKind === "cloud" && tierBlocksCloud) {
    cloudRefused = true;
    reason = `cloud refuzat: misiune cu memorie ${o.tier}; rămâne local`;
    candidates = enabled.filter((p) => p.kind === "local");
  } else if (wantKind) {
    reason = `ales explicit: primul ${wantKind} activ`;
    candidates = wantKind === "cloud"
      ? [...enabled.filter((p) => p.kind === "cloud"),
         ...enabled.filter((p) => p.kind === "local")]
      : enabled.filter((p) => p.kind === "local");
  } else {
    reason = "implicit local";
    candidates = enabled.filter((p) => p.kind === "local");
  }

  if (!candidates.length)
    throw new ProviderSelectionError(
      cloudRefused || tierBlocksCloud
        ? `misiune ${o.tier} cere local, dar niciun provider local activ (cloud refuzat)`
        : "niciun provider local activ (nu cad tăcut pe cloud)");

  // Bugetul scoate din lanț providerii epuizați azi; dacă toți sunt
  // epuizați, blocare cinstită, nu apel peste plafon.
  let chain = candidates;
  if (o.budgets) {
    const open = candidates.filter((p) => !o.budgets!.isExhausted(p, o.now));
    if (!open.length) {
      const first = candidates[0]!;
      throw new ProviderBudgetError(
        first.id, o.budgets.usedToday(first.id, o.now), first.budgetDailyTokens);
    }
    if (open[0]!.id !== candidates[0]!.id)
      reason += `; ${candidates[0]!.id} peste bugetul zilnic, trec la ${open[0]!.id}`;
    chain = open;
  }
  return { provider: chain[0]!, chain, cleanedText, explicit, cloudRefused, reason };
}

// ─── Fallback cu proveniență ───

export interface FallbackEvent {
  type: "provider:fallback";
  from: string;
  to: string;
  /** Cod sigur (http_500, budget_exceeded, network_error…), fără conținut/chei. */
  reason: string;
  at: string;
}

function safeReason(err: unknown): string {
  const e = err as { code?: unknown; status?: unknown; name?: unknown };
  if (typeof e?.code === "string" && e.code) return e.code;
  if (typeof e?.status === "number") return `http_${e.status}`;
  return "provider_error";
}
const isAbort = (err: unknown) =>
  (err as { name?: unknown })?.name === "AbortError"
  || (err as { code?: unknown })?.code === "aborted";

/**
 * Rulează attempt(provider) pe lanț, în ordine. La eșec trece la următorul
 * și emite proveniența {from,to,reason}. Abortul utilizatorului NU cade
 * pe alt provider. Ultima eroare se propagă neschimbată (deja sigură).
 * Cu `budgets`, providerii epuizați azi sunt săriți ÎNAINTE de attempt
 * (zero apel), cu eveniment {reason:"budget_exceeded"}; dacă toți sunt
 * epuizați, ProviderBudgetError, tot fără niciun apel.
 */
export async function runWithFallback<T>(
  chain: ProviderConfig[],
  attempt: (provider: ProviderConfig) => Promise<T>,
  opts: {
    onFallback?: (event: FallbackEvent) => void;
    nowFn?: () => Date;
    budgets?: ProviderBudgetTracker;
    now?: Date;
  } = {},
): Promise<{ result: T; provider: ProviderConfig; fallbacks: FallbackEvent[] }> {
  if (!chain.length) throw new ProviderSelectionError("lanț de fallback gol");
  const fallbacks: FallbackEvent[] = [];
  const at = () => (opts.nowFn?.() ?? new Date()).toISOString();
  const budgets = opts.budgets;
  const epuizat = (p: ProviderConfig) => Boolean(budgets?.isExhausted(p, opts.now));
  if (budgets && chain.every(epuizat)) {
    const first = chain[0]!;
    throw new ProviderBudgetError(
      first.id, budgets.usedToday(first.id, opts.now), first.budgetDailyTokens);
  }
  let lastErr: unknown;
  for (let i = 0; i < chain.length; i++) {
    const provider = chain[i]!;
    if (epuizat(provider)) {
      // Epuizat: sărit fără attempt; proveniența merge spre următorul.
      const next = chain.slice(i + 1).find((p) => !epuizat(p));
      if (!next) continue;
      const event: FallbackEvent = {
        type: "provider:fallback", from: provider.id, to: next.id,
        reason: "budget_exceeded", at: at(),
      };
      fallbacks.push(event);
      opts.onFallback?.(event);
      continue;
    }
    try {
      return { result: await attempt(provider), provider, fallbacks };
    } catch (err) {
      if (isAbort(err) || i === chain.length - 1) throw err;
      lastErr = err;
      const next = chain.slice(i + 1).find((p) => !epuizat(p));
      if (!next) throw err;
      const event: FallbackEvent = {
        type: "provider:fallback", from: provider.id, to: next.id,
        reason: safeReason(err), at: at(),
      };
      fallbacks.push(event);
      opts.onFallback?.(event);
    }
  }
  throw lastErr; // de neatins: ultimul eșec aruncă mai sus
}

// ─── Apel OpenAI-compatible compatibil CallModel ───

export interface FetchResponseLike {
  ok: boolean;
  status: number;
  headers: { get(name: string): string | null };
  text(): Promise<string>;
  json(): Promise<unknown>;
  body?: ReadableStream<Uint8Array> | null;
}
export type FetchFn = (
  url: string,
  init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal },
) => Promise<FetchResponseLike>;

export interface MakeCallModelOptions {
  budgets?: ProviderBudgetTracker;
  /** Mediu pentru apiKeyEnv (implicit process.env); injectabil în teste. */
  env?: Record<string, string | undefined>;
  /** Streaming SSE (implicit true, ca în core; JSON non-SSE e parsat oricum). */
  stream?: boolean;
  timeoutMs?: number;
  temperature?: number;
  now?: Date;
}

/** Cheia se rezolvă doar aici, la apel, și nu părăsește header-ul. */
function resolveApiKey(p: ProviderConfig, env: Record<string, string | undefined>): string | undefined {
  if (p.apiKeyEnv) {
    const v = env[p.apiKeyEnv]?.trim();
    if (!v) throw new ProviderCallError(p.id, "missing_api_key",
      `provider ${p.id}: variabila ${p.apiKeyEnv} lipsește/e goală`);
    return v;
  }
  if (p.apiKeyFile) {
    assertPrivateFile(p.apiKeyFile, `provider ${p.id} apiKeyFile`);
    const raw = readFileSync(p.apiKeyFile, "utf8").trim();
    let v = raw;
    if (p.apiKeyJsonPath) {
      try {
        let cur: unknown = JSON.parse(raw);
        for (const part of p.apiKeyJsonPath.split("."))
          cur = (cur as Record<string, unknown>)?.[part];
        v = typeof cur === "string" ? cur.trim() : "";
      } catch { v = ""; }
    }
    if (!v) throw new ProviderCallError(p.id, "missing_api_key",
      `provider ${p.id}: fișierul de cheie e gol`);
    return v;
  }
  return undefined;
}

function toOaiMessages(messages: Message[]) {
  return messages.map((m) => {
    if (m.role === "tool")
      return { role: "tool", tool_call_id: m.tool_call_id, content: m.content ?? "" };
    if (m.tool_calls?.length)
      return {
        role: "assistant", content: m.content ?? "",
        tool_calls: m.tool_calls.map((tc) => ({
          id: tc.id, type: "function",
          function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
        })),
      };
    return { role: m.role, content: m.content ?? "" };
  });
}
const toOaiTools = (tools: ToolDefinition[]) => tools.map((t) => ({
  type: "function",
  function: { name: t.name, description: t.description, parameters: t.parameters },
}));
const parseArgs = (raw: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(raw || "{}") as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? v as Record<string, unknown> : {};
  } catch { return {}; }
};
const estimateTokens = (text: string) => Math.max(1, Math.ceil(text.length / 4));

type UsageRaw = { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
// Acceptă doar numere finite >= 0 (floor); restul cade pe estimare.
const tokenValid = (v: unknown): number | undefined =>
  typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.floor(v) : undefined;
function toUsage(raw: UsageRaw | undefined, messages: Message[], outText: string) {
  const promptTokens = tokenValid(raw?.prompt_tokens)
    ?? estimateTokens(messages.map((m) => m.content ?? "").join("\n"));
  const completionTokens = tokenValid(raw?.completion_tokens) ?? estimateTokens(outText);
  return {
    promptTokens, completionTokens,
    totalTokens: tokenValid(raw?.total_tokens) ?? promptTokens + completionTokens,
  };
}

/**
 * CallModel pentru un provider: POST {baseUrl}/chat/completions,
 * streaming SSE sau JSON, tool_calls native. Erorile nu conțin cheia,
 * body-ul răspunsului sau conținutul misiunii.
 */
export function makeCallModel(
  provider: ProviderConfig,
  fetchFn: FetchFn = fetch as unknown as FetchFn,
  opts: MakeCallModelOptions = {},
): CallModel {
  return async (messages, options) => {
    opts.budgets?.assertAvailable(provider, opts.now);
    const apiKey = resolveApiKey(provider, opts.env ?? process.env);
    const stream = opts.stream ?? true;
    const timeoutMs = opts.timeoutMs ?? 120_000;
    const signals = [options.signal, AbortSignal.timeout(timeoutMs)].filter(Boolean);
    const signal = signals.length > 1 && typeof AbortSignal.any === "function"
      ? AbortSignal.any(signals) : signals[0];
    let res: FetchResponseLike;
    try {
      res = await fetchFn(`${provider.baseUrl.replace(/\/+$/, "")}/chat/completions`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
        },
        body: JSON.stringify({
          model: provider.model,
          messages: toOaiMessages(messages),
          ...(options.tools.length
            ? { tools: toOaiTools(options.tools), tool_choice: "auto" } : {}),
          max_tokens: options.maxTokens,
          temperature: opts.temperature ?? 0.3,
          stream,
          ...(stream ? { stream_options: { include_usage: true } } : {}),
        }),
        signal,
      });
    } catch (err) {
      if (isAbort(err) || options.signal?.aborted)
        throw new ProviderCallError(provider.id, "aborted",
          `provider ${provider.id}: apel anulat`);
      // Mesajul original poate conține URL/detalii de rețea: nu-l propagăm.
      throw new ProviderCallError(provider.id, "network_error",
        `provider ${provider.id}: network error (fetch failed)`);
    }
    if (!res.ok) {
      // Body-ul NU se citește în eroare: poate ecoua conținut sau cheia.
      const hint = res.status === 429 ? " rate limit"
        : res.status >= 500 ? " server error" : "";
      throw new ProviderCallError(provider.id, `http_${res.status}`,
        `provider ${provider.id}: HTTP ${res.status}${hint}`, res.status);
    }

    const ctype = res.headers.get("content-type") ?? "";
    let result: CallModelResult;
    if (!ctype.includes("text/event-stream") || !res.body) {
      const data = (await res.json().catch(() => null)) as {
        choices?: Array<{
          message?: {
            content?: string; reasoning_content?: string;
            tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }>;
          };
          finish_reason?: string;
        }>;
        usage?: UsageRaw;
      } | null;
      if (!data) throw new ProviderCallError(provider.id, "bad_response",
        `provider ${provider.id}: răspuns JSON invalid`);
      const choice = data.choices?.[0];
      const text = choice?.message?.content ?? "";
      if (choice?.message?.reasoning_content)
        options.callbacks.onReasoning(choice.message.reasoning_content);
      if (text) options.callbacks.onToken(text);
      const toolCalls: ToolCall[] = (choice?.message?.tool_calls ?? []).map((tc) => ({
        id: tc.id, name: tc.function.name, arguments: parseArgs(tc.function.arguments),
      }));
      const usage = toUsage(data.usage, messages, text + JSON.stringify(toolCalls));
      result = {
        text, toolCalls, finishReason: choice?.finish_reason ?? "stop", usage,
        rawUsage: { input_tokens: usage.promptTokens, output_tokens: usage.completionTokens },
      };
    } else {
      let text = "", finishReason = "stop";
      let usageRaw: UsageRaw | undefined;
      const calls = new Map<number, { id: string; name: string; args: string; begun: boolean }>();
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buf = "";
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          buf += decoder.decode(value, { stream: true });
          let nl: number;
          while ((nl = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, nl).trim();
            buf = buf.slice(nl + 1);
            if (!line.startsWith("data:")) continue;
            const payload = line.slice(5).trim();
            if (!payload || payload === "[DONE]") continue;
            let chunk: {
              choices?: Array<{
                delta?: {
                  content?: string; reasoning_content?: string;
                  tool_calls?: Array<{
                    index?: number; id?: string;
                    function?: { name?: string; arguments?: string };
                  }>;
                };
                finish_reason?: string;
              }>;
              usage?: UsageRaw;
            };
            try { chunk = JSON.parse(payload); } catch { continue; }
            if (chunk.usage) usageRaw = chunk.usage;
            const choice = chunk.choices?.[0];
            if (!choice) continue;
            if (choice.finish_reason) finishReason = choice.finish_reason;
            const delta = choice.delta?.content ?? "";
            if (delta) { text += delta; options.callbacks.onToken(delta); }
            if (choice.delta?.reasoning_content)
              options.callbacks.onReasoning(choice.delta.reasoning_content);
            for (const tc of choice.delta?.tool_calls ?? []) {
              const idx = tc.index ?? 0;
              let cur = calls.get(idx);
              if (!cur) {
                cur = { id: tc.id ?? `call_${idx}`, name: "", args: "", begun: false };
                calls.set(idx, cur);
              }
              if (tc.id) cur.id = tc.id;
              if (tc.function?.name) cur.name += tc.function.name;
              if (cur.name && !cur.begun) {
                cur.begun = true;
                options.callbacks.onToolCallBegin(cur.id, cur.name);
              }
              const frag = tc.function?.arguments ?? "";
              if (frag) { cur.args += frag; options.callbacks.onToolCallDelta(cur.id, frag); }
            }
          }
        }
      } catch (err) {
        // Stream rupt la mijloc: decontează textul deja primit înainte de a propaga eroarea.
        if (text !== "") opts.budgets?.record(provider.id, estimateTokens(text), opts.now);
        throw err;
      }
      const toolCalls: ToolCall[] = [...calls.values()].filter((c) => c.name).map((c) => ({
        id: c.id, name: c.name, arguments: parseArgs(c.args),
      }));
      const usage = toUsage(usageRaw, messages, text + JSON.stringify(toolCalls));
      result = {
        text, toolCalls, finishReason, usage,
        rawUsage: { input_tokens: usage.promptTokens, output_tokens: usage.completionTokens },
      };
    }
    opts.budgets?.record(provider.id, result.usage.totalTokens, opts.now);
    return result;
  };
}

/** CallModel peste lanțul de fallback, cu evenimente de proveniență. */
export function makeFallbackCallModel(
  chain: ProviderConfig[],
  fetchFn: FetchFn = fetch as unknown as FetchFn,
  opts: MakeCallModelOptions & { onFallback?: (event: FallbackEvent) => void } = {},
): CallModel {
  return async (messages, options) => {
    const { result } = await runWithFallback(
      chain,
      (p) => makeCallModel(p, fetchFn, opts)(messages, options),
      { onFallback: opts.onFallback, budgets: opts.budgets, now: opts.now },
    );
    return result;
  };
}

/** ModelEntry gata de pus în LoopDeps.models. */
export function toModelEntry(
  provider: ProviderConfig,
  fetchFn: FetchFn = fetch as unknown as FetchFn,
  opts: MakeCallModelOptions & { charsPerToken?: number } = {},
): ModelEntry {
  return {
    name: provider.id,
    callModel: makeCallModel(provider, fetchFn, opts),
    charsPerToken: opts.charsPerToken ?? 3.5,
    maxContextTokens: provider.contextTokens,
  };
}

// ─── Status fără chei ───

export interface ProviderStatus {
  id: string;
  kind: ProviderKind;
  model: string;
  enabled: boolean;
  contextTokens: number;
  budgetDailyTokens: number;
  budgetUsedToday: number;
  /** null = fără plafon. */
  budgetRemainingToday: number | null;
  hasApiKeySource: boolean;
}

export function providerStatus(
  providers: ProviderConfig[],
  budgets?: ProviderBudgetTracker,
  now?: Date,
): ProviderStatus[] {
  return providers.map((p) => ({
    id: p.id, kind: p.kind, model: p.model, enabled: p.enabled,
    contextTokens: p.contextTokens,
    budgetDailyTokens: p.budgetDailyTokens,
    budgetUsedToday: budgets?.usedToday(p.id, now) ?? 0,
    budgetRemainingToday: budgets ? budgets.remaining(p, now) : (p.budgetDailyTokens > 0 ? p.budgetDailyTokens : null),
    hasApiKeySource: Boolean(p.apiKeyEnv || p.apiKeyFile),
  }));
}
