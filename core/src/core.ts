/**
 * meow-core — felia verticală peste loop-v8 (copia curățată din loop.ts).
 * Optimizările Hades↔pi 2026-12-20 (Lord: „Aplică toate 8, în ordinea
 * convenită”): auth per device (auth.ts), context real 8K cu compaction
 * vie, store cu index + checkpoint anti-trunchiere, stări de misiune
 * persistate înainte de efect (crash-consistency), mock îngrădit cu
 * re-probe, buget cu reset zilnic. Aprobare cu digest: text exact +
 * SHA-256, one-use, timeout = refuz; digestul NU mai e public în status.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync, chmodSync, closeSync, constants as fsConstants, existsSync,
  fchmodSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readSync, readdirSync,
  renameSync, statSync, unlinkSync, writeFileSync,
  writeSync,
} from "node:fs";
import { isAbsolute, join, normalize, resolve, sep } from "node:path";
import { runSotaLoop, TurnState } from "./loop.ts";
import { EffectJournal } from "./effect-journal.ts";
import { parseCoreEvent } from "./event-guard.ts";
import { DeviceStore } from "./auth.ts";
import { FeaturesStore } from "./features.ts";
import { ArtifactsStore } from "./artifacts.ts";
import {
  UpdateError, UpdateStore, validatePublishInput,
  type PublishedUpdate,
} from "./update.ts";
import { webSearch, webFetch, validatePublicUrl } from "./web.ts";
import { classifyIntent, resolveFromInventory, type InstalledApp } from "./intent.ts";
import { approvalHumanSummary } from "./approval-summary.ts";
import {
  buildBlindReviewInput, runBlindReview, type BlindReviewVerdict,
} from "./blind-review.ts";
import {
  loadProvidersConfig, makeFallbackCallModel, providerStatus, selectProvider,
  ProviderBudgetTracker, type ProviderConfig, type FetchFn,
} from "./providers.ts";
import { proposeEdit, executeEdit } from "./file-edit.ts";
import {
  OperationLedger, payloadHash, resolveOperationId,
  type OperationRecord, type OperationState, type OperationStatus,
} from "./operations.ts";
export { OperationConflictError, OperationIdError } from "./operations.ts";
export type { OperationStatus } from "./operations.ts";
import { runConfinedPi, DELEGATE_OUTPUT_CAP_BYTES, PI_CONFIG_FILES_RO } from "./delegate-sandbox.ts";
import {
  MemoryStore, extractHeuristic, isNoise, isValidMemoryScope,
  type MemoryProposal, type MemoryTier, type MemoryType,
} from "./memory.ts";
import type {
  CallModel, CompactionStrategy, LoopDeps, LoopEvent, LoopResult, Message,
  MemoryRetriever, PermissionGate, SelfAssessment, TokenBudget, ToolCall,
  ToolDefinition, ToolSelector,
} from "./loop.ts";

export interface CoreConfig {
  dataDir: string;
  sandboxDir: string;
  modelBaseUrl: string;
  model: string;
  modelApiKey?: string;
  forceMock: boolean;
  approvalTimeoutMs: number;
  /** Fereastra reală a modelului (env MEOW_CONTEXT_TOKENS, implicit 8192). */
  contextTokens?: number;
  /** Buget zilnic de tokeni (env MEOW_BUDGET_DAILY, implicit 200000). */
  budgetDaily?: number;
  /** Interval re-probe model când e mock neforțat (implicit 30s). */
  reprobeMs?: number;
  /** Rotație events.jsonl la atâția bytes (implicit 10MB). */
  eventsMaxBytes?: number;
  /** Index FTS5 în memorie (implicit pornit; MEOW_FTS5=0 îl oprește). */
  fts?: boolean;
  /** Delegare către pi (MemoryHub bidirecțional): binar + provider/model. */
  piBin?: string;
  piProvider?: string;
  piModel?: string;
  delegateTimeoutMs?: number;
  /** Confinare pi (delegate-sandbox.ts): bwrap obligatoriu, refuz fără el. */
  piBwrapPath?: string;
  piNodeDir?: string;
  /** Opt-in explicit: config pi cu auth montat RO în sandbox. Implicit oprit. */
  piAuthDirRo?: string;
  /** Opt-in explicit: variabile de mediu trecute voit la pi. Implicit niciuna. */
  piEnvAllowlist?: string[];
  /** Token GitHub opțional, citit din fișier 0600 pe PC, niciodată prin chat. */
  githubTokenFile?: string;
  /** Director release-uri APK (implicit data/releases; env MEOW_RELEASES_DIR). */
  releasesDir?: string;
  /** Injectabil pentru teste web/github. */
  webFetchFn?: typeof fetch;
  /** Config provideri JSON 0600 (multi-provider); implicit data/providers.json dacă există. */
  providersFile?: string;
  providers?: ProviderConfig[];
  providerFetchFn?: FetchFn;
  webResolveDns?: (hostname: string) => Promise<string[]>;
  /**
   * Revizorul orb (blind-review.ts): funcție injectată care primește
   * DOAR promptul construit din DTO allowlist (diff+teste, fără
   * povestea autorului) și întoarce outputul brut al modelului.
   * Absent = fără review (câmpul lipsește de pe card, cinstit).
   * Verdictul e consultativ: gate-ul rămâne singura autoritate.
   */
  blindReviewer?: (prompt: string) => Promise<string>;
  blindReviewTimeoutMs?: number;
  blindReviewModel?: string;
}

export interface Approval {
  id: string;
  /** Cheia de idempotență persistentă (operations.ts); nu acordă permisiuni. */
  operation_id?: string;
  mission_id: string;
  tool: string;
  text: string;
  digest: string;
  created_at: string;
  expires_at: string;
  status: "pending" | "approved" | "rejected" | "timeout" | "cancelled";
  /** Argumentele tool-ului, persistate ca aprobarea să poată executa după restart. */
  args?: Record<string, unknown>;
  /** approved + pending_exec = aprobat dar neexecutat (crash): se execută la boot. */
  exec_state?: "pending_exec" | "executing" | "executed" | "pending_device"
    | "delivered_uncertain" | "acked" | "cancelled" | "uncertain";
  /** Misiunea originală, pentru reluarea buclei după execuția restaurată. */
  mission_text?: string;
  /** Verdictul revizorului orb, legat de digest; consultativ, nu veto. */
  blind_review?: BlindReviewVerdict;
}

interface PendingApproval extends Approval {
  /** null pentru aprobări restaurate după restart (bucla originală nu mai există). */
  resolve: ((ok: boolean) => void) | null;
  timer: ReturnType<typeof setTimeout> | null;
}

export type MissionRecordState =
  | "queued" | "running" | "awaiting_approval" | "approved_pending_exec"
  | "done" | "error" | "cancelled";

export interface MissionRecord {
  id: string;
  operation_id?: string;
  text: string;
  conversation_id?: string | null;
  goal_id?: string | null;
  state: MissionRecordState;
  queued_at: string;
  started_at?: string;
  /** Reluată după crash (o singură dată; a doua cădere = error). */
  resumed?: boolean;
  continuation_of?: string;
}

export interface QueuedMission { id: string; text: string; queued_at: string; }

/** Eveniment live pentru /stream (SSE autentificat): textul curge progresiv. */
export interface StreamOut {
  seq: number; ts: string; type: string;
  mission_id: string | null; data: Record<string, unknown>;
}

export interface DeviceScreenElement {
  text: string; desc: string; class_name: string; clickable: boolean;
  password: boolean; bounds: [number, number, number, number];
}
export interface DeviceScreen {
  device_id: string; package_name: string; captured_at: string;
  elements: DeviceScreenElement[];
}

/** Extrage răspunsul parțial din argumentele JSON încă incomplete ale final_answer. */
export function partialAnswer(argsJson: string): string {
  const m = argsJson.match(/"answer"\s*:\s*"/);
  if (!m || m.index === undefined) return "";
  let raw = argsJson.slice(m.index + m[0].length);
  // Taie la ghilimeaua de închidere neescapată, dacă a sosit deja.
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === '"' && raw[i - 1] !== "\\") { raw = raw.slice(0, i); break; }
  }
  for (let trim = 0; trim < 8; trim++) {
    try { return JSON.parse('"' + raw + '"') as string; }
    catch { raw = raw.slice(0, -1); if (!raw) return ""; }
  }
  return "";
}

interface CoreEvent {
  seq: number;
  ts: string;
  type: string;
  mission_id: string | null;
  caused_by: string | null;
  prev_hash: string;
  hash: string;
  payload: Record<string, unknown>;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const nowIso = () => new Date().toISOString();
const MAX_FILE_BYTES = 64 * 1024;
/** Cap output tool în context (înlocuiește resultSink-ul tăiat din loop). */
const MAX_TOOL_OUTPUT_CHARS = 8000;
export const CHARS_PER_TOKEN = 2.5;
const CONTINUATION_MARKER = "[continuare-aprobare]";

/**
 * Sanitizare payload pentru log + /events: conținutul (output/text/content…)
 * devine lungime, niciodată text. Cheile scurte de audit rămân.
 */
const CONTENT_KEYS = new Set([
  "output", "text", "content", "delta", "answer", "userMessage", "query",
  "summary", "digest", "message", "error", "reason", "url",
]);
export function sanitizePayload(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return value.length > 120 ? { len: value.length } : value;
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) {
    return depth >= 2 ? { len: value.length }
      : value.slice(0, 20).map((v) => sanitizePayload(v, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (CONTENT_KEYS.has(k) && typeof v === "string") out[k + "_len"] = v.length;
    else if (CONTENT_KEYS.has(k)) out[k + "_len"] = typeof v === "object" && v !== null ? 0 : String(v).length;
    else if (k === "arguments" && typeof v === "object" && v !== null) {
      const args = v as Record<string, unknown>;
      out.args_keys = Object.keys(args);
      if (typeof args.path === "string") out.path = args.path.slice(0, 120);
    } else out[k] = sanitizePayload(v, depth + 1);
  }
  return out;
}

export interface EventsCheckpoint { count: number; last_hash: string; }

export class EventLog {
  private seq = 0;
  private lastHash = "GENESIS";
  private fd: number;
  private size = 0;
  readonly path: string;
  private archivePath: string;
  private maxBytes: number;
  /** Apelat după fiecare append (checkpoint în state.json, throttled de core). */
  onAppend: ((checkpoint: EventsCheckpoint) => void) | null = null;

  constructor(dataDir: string, maxBytes = 10 * 1024 * 1024) {
    mkdirSync(dataDir, { recursive: true });
    this.path = join(dataDir, "events.jsonl");
    this.archivePath = this.path + ".1";
    this.maxBytes = maxBytes;
    const last = this.readTailEvent();
    if (last) { this.seq = last.seq; this.lastHash = last.hash; }
    this.fd = openSync(this.path, "a");
    this.size = existsSync(this.path) ? statSync(this.path).size : 0;
  }

  close(): void {
    try { closeSync(this.fd); } catch { /* deja închis */ }
  }

  checkpoint(): EventsCheckpoint {
    return { count: this.seq, last_hash: this.lastHash };
  }

  /** Doar coada fișierului (ultimii 64KB), niciodată recitire totală la append. */
  private readTailEvent(): CoreEvent | null {
    for (const path of [this.path, this.archivePath]) {
      if (!existsSync(path)) continue;
      const size = statSync(path).size;
      if (!size) continue;
      const len = Math.min(size, 65_536);
      const buf = Buffer.alloc(len);
      const fd = openSync(path, "r");
      try { readSync(fd, buf, 0, len, size - len); } finally { closeSync(fd); }
      const lines = buf.toString("utf8", 0, len).trim().split("\n").filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i--) {
        const parsed = parseCoreEvent(lines[i]!);
        if (parsed.ok) return parsed.event;
        // linie tăiată/invalidă la coadă: nu bootstrap-ează seq/hash
      }
    }
    return null;
  }

  private rotateIfNeeded(): void {
    if (this.size < this.maxBytes) return;
    closeSync(this.fd);
    renameSync(this.path, this.archivePath); // arhiva veche e înlocuită (o generație)
    this.fd = openSync(this.path, "a");
    this.size = 0;
  }

  append(type: string, payload: Record<string, unknown>, missionId: string | null = null, causedBy: string | null = null): CoreEvent {
    // Alt proces a scris între timp (restart suprapus)? Re-sincronizăm doar
    // coada, doar când mărimea de pe disc diferă de cea urmărită.
    const diskSize = existsSync(this.path) ? statSync(this.path).size : 0;
    if (diskSize !== this.size) {
      const last = this.readTailEvent();
      if (last && last.seq > this.seq) { this.seq = last.seq; this.lastHash = last.hash; }
      this.size = diskSize;
    }
    this.rotateIfNeeded();
    const base = {
      seq: this.seq + 1, ts: nowIso(), type, mission_id: missionId,
      caused_by: causedBy, prev_hash: this.lastHash,
      payload: sanitizePayload(payload) as Record<string, unknown>,
    };
    const hash = sha256(JSON.stringify(base));
    const event: CoreEvent = { ...base, hash };
    const line = JSON.stringify(event) + "\n";
    writeSync(this.fd, line);
    this.size += Buffer.byteLength(line);
    this.seq = event.seq;
    this.lastHash = hash;
    this.onAppend?.(this.checkpoint());
    return event;
  }

  /** Corupere structurală detectată la ultima citire (fail-closed în verify). */
  private corrupt: { line: number; reason: string } | null = null;

  private readAll(): CoreEvent[] {
    const out: CoreEvent[] = [];
    this.corrupt = null;
    for (const path of [this.archivePath, this.path]) {
      if (!existsSync(path)) continue;
      const lines = readFileSync(path, "utf8").trim().split("\n").filter(Boolean);
      lines.forEach((line, idx) => {
        const parsed = parseCoreEvent(line);
        if (parsed.ok) { out.push(parsed.event); return; }
        // Ultima linie a fișierului curent poate fi tăiată la scriere
        // (crash mid-append): tolerată doar la coadă, niciodată în interior.
        const isTail = path === this.path && idx === lines.length - 1;
        if (!isTail && !this.corrupt) {
          this.corrupt = { line: idx + 1, reason: parsed.reason };
        }
      });
    }
    return out;
  }

  tail(n = 50): CoreEvent[] {
    return this.readAll().slice(-n);
  }

  /**
   * Verifică lanțul hash + checkpoint-ul extern din state.json: tăierea
   * cozii (trunchiere) e detectată, nu trece ca ok.
   */
  verify(checkpoint?: EventsCheckpoint):
    { ok: boolean; count: number; brokenAt?: number; reason?: string } {
    const events = this.readAll();
    if (this.corrupt) {
      return { ok: false, count: events.length, brokenAt: this.corrupt.line,
        reason: `corrupt_event:${this.corrupt.reason}` };
    }
    // Fără arhivă, primul eveniment păstrat trebuie să fie seq 1/GENESIS;
    // altfel o înregistrare omisă ar trece verificarea lanțului.
    if (events.length && !existsSync(this.archivePath)
        && (events[0]!.seq !== 1 || events[0]!.prev_hash !== "GENESIS")) {
      return { ok: false, count: events.length, brokenAt: events[0]!.seq,
        reason: "chain_broken" };
    }
    let prev: string | null = null;
    for (const e of events) {
      const { hash, ...base } = e;
      if (prev !== null && e.prev_hash !== prev) {
        return { ok: false, count: events.length, brokenAt: e.seq, reason: "chain_broken" };
      }
      if (e.seq === 1 && e.prev_hash !== "GENESIS") {
        return { ok: false, count: events.length, brokenAt: e.seq, reason: "chain_broken" };
      }
      if (sha256(JSON.stringify(base)) !== hash) {
        return { ok: false, count: events.length, brokenAt: e.seq, reason: "hash_mismatch" };
      }
      prev = hash;
    }
    if (checkpoint && checkpoint.count > 0) {
      const maxSeq = events.at(-1)?.seq ?? 0;
      if (maxSeq < checkpoint.count) {
        return { ok: false, count: events.length, reason: "truncated" };
      }
      const anchored = events.find((e) => e.seq === checkpoint.count);
      if (anchored && anchored.hash !== checkpoint.last_hash) {
        return { ok: false, count: events.length, brokenAt: checkpoint.count, reason: "checkpoint_mismatch" };
      }
      // anchored lipsă = checkpoint rotit în arhiva pierdută: nu mai e verificabil.
    }
    return { ok: true, count: events.length };
  }
}

const TOOLS: ToolDefinition[] = [
  {
    name: "list_files", description: "Listează fișierele din sandbox (read-only).", readOnly: true,
    parameters: { type: "object", properties: { path: { type: "string", description: "Subfolder relativ, implicit rădăcina" } }, required: [] },
  },
  {
    name: "read_file", description: "Citește un fișier text din sandbox (read-only).", readOnly: true,
    parameters: { type: "object", properties: { path: { type: "string", description: "Cale relativă în sandbox" } }, required: ["path"] },
  },
  {
    name: "write_file", description: "Scrie un fișier în sandbox. Mutabil: cere aprobarea lui Lord prin poartă, cu digest.", readOnly: false,
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Cale relativă în sandbox" },
        content: { type: "string", description: "Conținutul exact de scris" },
      },
      required: ["path", "content"],
    },
  },
  {
    name: "file_edit", description: "Editează un fișier din sandbox înlocuind old_text exact (o singură apariție) cu new_text. Mutabil: aprobarea lui Lord pe diff exact + digest, CAS la execuție.",
    readOnly: false,
    parameters: {
      type: "object",
      properties: {
        path: { type: "string", description: "Cale relativă în sandbox" },
        old_text: { type: "string", description: "Textul exact existent, o singură apariție" },
        new_text: { type: "string", description: "Textul nou" },
      },
      required: ["path", "old_text", "new_text"],
    },
  },
  {
    name: "read_image", description: "Citește o imagine din sandbox (format/dimensiuni). Descrierea vizuală cere provider cu viziune; fără el, refuz cinstit.",
    readOnly: true,
    parameters: {
      type: "object",
      properties: { path: { type: "string", description: "Cale relativă în sandbox" } },
      required: ["path"],
    },
  },
];

const DELEGATE_TOOL: ToolDefinition = {
  name: "delegate_to_pi",
  description: "Deleagă o sub-sarcină de analiză/review lui pi (agent extern pe PC, read-only). " +
    "Mutabil prin poartă: cere aprobarea lui Lord cu digest. Rezultatul revine ca raport, " +
    "niciodată scriere directă în core/memorie.",
  readOnly: false,
  parameters: {
    type: "object",
    properties: {
      task: { type: "string", description: "Sub-sarcina exactă pentru pi, în română" },
    },
    required: ["task"],
  },
};

const WEB_TOOLS: ToolDefinition[] = [
  { name: "web_search", description: "Caută pe web (read-only, fără login). Interogarea pleacă extern: cere aprobare cu digest. Citează sursele în răspuns.", readOnly: false,
    parameters: { type: "object", properties: { query: { type: "string", description: "Interogarea exactă" } }, required: ["query"] } },
  { name: "web_fetch", description: "Citește o pagină publică (read-only, SSRF blocat). Cere aprobare cu digest. Citează URL-ul final.", readOnly: false,
    parameters: { type: "object", properties: { url: { type: "string", description: "URL public http/https" } }, required: ["url"] } },
  { name: "github_search", description: "Caută repo-uri publice pe GitHub (read-only). Cere aprobare cu digest. Citează URL-urile.", readOnly: false,
    parameters: { type: "object", properties: { query: { type: "string", description: "Interogarea GitHub exactă" } }, required: ["query"] } },
  { name: "create_artifact", description: "Creează un artefact/card HTML aur-pe-negru salvat în core, vizibil în app. Cere aprobare cu digest.", readOnly: false,
    parameters: { type: "object", properties: {
      title: { type: "string", description: "Titlul artefactului" }, text: { type: "string", description: "Conținut text/markdown" },
      kind: { type: "string", description: "card|page|note" } }, required: ["title", "text"] } },
];

const dayKey = (d = new Date()) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

function imageInfo(buf: Buffer): { format: string; width: number; height: number } {
  if (buf.length >= 24 && buf.toString("ascii", 1, 4) === "PNG")
    return { format: "PNG", width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf.length >= 10 && buf.toString("ascii", 0, 3) === "GIF")
    return { format: "GIF", width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) break;
      const marker = buf[i + 1], len = buf.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xc3)
        return { format: "JPEG", width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
      i += 2 + len;
    }
    return { format: "JPEG", width: 0, height: 0 };
  }
  if (buf.length >= 12 && buf.toString("ascii", 0, 4) === "RIFF")
    return { format: "WEBP", width: 0, height: 0 };
  return { format: "necunoscut", width: 0, height: 0 };
}

export class MeowCore {
  readonly cfg: CoreConfig;
  readonly events: EventLog;
  private effectJournal: EffectJournal;
  readonly memory: MemoryStore;
  readonly devices: DeviceStore;
  readonly features: FeaturesStore;
  readonly artifacts: ArtifactsStore;
  readonly updates: UpdateStore;
  settings: { agent_name: string; vibe: string; budget_daily: number; default_tier: string } = { agent_name: "Hades", vibe: "gardianul memoriei și al porților", budget_daily: 200_000, default_tier: "internal" };
  readonly contextTokens: number;
  budgetLimit: number;
  modelMode: "mock" | "local" = "mock";
  loopState: string = TurnState.DONE;
  mission: string | null = null;
  missionId: string | null = null;
  missionState: "idle" | "running" | "done" | "error" = "idle";
  lastResult: { text: string; stopReason: string; totalTokens: number; finished_at: string } | null = null;
  tokens = { prompt: 0, completion: 0, total: 0, model_calls: 0 };
  self: SelfAssessment | null = null;
  compactions = 0;
  eventsIntegrity: { ok: boolean; reason?: string } = { ok: true };
  private approvals = new Map<string, PendingApproval>();
  private missions = new Map<string, MissionRecord>();
  /** Registru idempotent persistent (state.json): status/anulare per ID. */
  readonly operations = new OperationLedger();
  private budgetUsed = 0;
  private budgetDay = dayKey();
  private eventsCheckpoint: EventsCheckpoint = { count: 0, last_hash: "GENESIS" };
  private reprobeTimer: ReturnType<typeof setInterval> | null = null;
  private streamListeners = new Set<(e: StreamOut) => void>();
  private streamBuffer: StreamOut[] = [];
  private streamSeq = 0;
  private lastScreen: DeviceScreen | null = null;
  /** Inventar real de aplicații per device (etichetă→pachet), raportat de app. */
  private appInventories = new Map<string,
    { apps: InstalledApp[]; updated_at: string; device_name: string }>();
  private closed = false;
  private sandboxRootFd: number | null = null;
  private sandboxUnavailableReason: string | null = null;
  private jobTimer: ReturnType<typeof setInterval> | null = null;
  readonly providers: ProviderConfig[] = [];
  readonly providerBudgets = new ProviderBudgetTracker();
  activeProviderId: string | null = null;
  private missionProviderChain: ProviderConfig[] | null = null;
  providersError: string | null = null;

  constructor(cfg: CoreConfig) {
    this.cfg = cfg;
    this.contextTokens = cfg.contextTokens
      ?? (Number(process.env.MEOW_CONTEXT_TOKENS ?? 8192) || 8192);
    this.budgetLimit = cfg.budgetDaily
      ?? (Number(process.env.MEOW_BUDGET_DAILY ?? 200_000) || 200_000);
    mkdirSync(cfg.dataDir, { recursive: true });
    if (this.hasSecureSandboxSupport()) {
      this.sandboxRootFd = this.openSandboxRoot(cfg.sandboxDir);
      // M3: root-ul nu trebuie să fie scriibil de grup/others (umask 0002 pe PC
      // îl crea 775 și delegarea ar fi refuzată); îl strângem la 700 la pornire.
      try { fchmodSync(this.sandboxRootFd, 0o700); } catch { /* scanarea delegării rămâne fail-closed */ }
    } else {
      this.sandboxUnavailableReason = "BLOCKED: operațiile sandbox cer O_NOFOLLOW și descriptori POSIX; Windows nu este suportat";
    }
    this.devices = new DeviceStore(cfg.dataDir);
    this.memory = new MemoryStore(cfg.dataDir, { fts: cfg.fts });
    this.features = new FeaturesStore(cfg.dataDir);
    this.artifacts = new ArtifactsStore(cfg.dataDir);
    this.updates = new UpdateStore(cfg.releasesDir ?? join(cfg.dataDir, "releases"));
    this.loadSettings();
    this.events = new EventLog(cfg.dataDir, cfg.eventsMaxBytes);
    this.effectJournal = new EffectJournal(cfg.dataDir);
    this.events.onAppend = (cp) => {
      this.eventsCheckpoint = cp;
      // Checkpoint persistat periodic (nu la fiecare eveniment): ancora e
      // o limită inferioară, suficientă pentru detecția trunchierii.
      if (cp.count % 50 === 0) this.persist();
    };
    // Multi-provider: local implicit din cfg + config 0600 opțional.
    const localProvider: ProviderConfig = {
      id: "local", kind: "local", baseUrl: cfg.modelBaseUrl, model: cfg.model,
      contextTokens: this.contextTokens, budgetDailyTokens: 0, enabled: true,
    };
    let configured: ProviderConfig[] = cfg.providers ?? [];
    const providersPath = cfg.providersFile ?? join(cfg.dataDir, "providers.json");
    if (!cfg.providers && existsSync(providersPath)) {
      try { configured = loadProvidersConfig(providersPath); }
      catch (err) { this.providersError = err instanceof Error ? err.message : String(err); }
    }
    this.providers.push(...configured);
    if (!this.providers.some((x) => x.kind === "local")) this.providers.unshift(localProvider);
    this.loadState();
    this.generateFeed();
    // Scheduler joburi: verificare la 20s, rulare vizibilă în events.
    this.jobTimer = setInterval(() => this.runDueJobs(), 20_000);
    if (typeof (this.jobTimer as { unref?: unknown }).unref === "function") {
      (this.jobTimer as unknown as { unref: () => void }).unref();
    }
  }


  // ─── Operații idempotente: înregistrare + sincronizare stare ───
  /** Aprobare existentă pentru o cheie deja acceptată (retry sigur). */
  private existingApproval(op: OperationRecord): Approval {
    const live = this.approvals.get(op.ref_id);
    if (live) { const { resolve: _r, timer: _t, ...rest } = live; return rest; }
    // Terminală și evacuată din map: identitatea + starea rămân, textul nu
    // se reține după terminal (minimizare); digestul intern nu se expune
    // decât prin căile existente, care îl filtrează după permisiune.
    return {
      id: op.ref_id, operation_id: op.operation_id,
      mission_id: op.mission_id ?? "", tool: op.tool ?? "",
      text: "", digest: op.approval_digest ?? "",
      created_at: op.created_at, expires_at: op.updated_at,
      status: op.state === "rejected" ? "rejected"
        : op.state === "timeout" ? "timeout"
        : op.state === "cancelled" ? "cancelled"
        : op.state === "awaiting_approval" ? "pending" : "approved",
      exec_state: op.state === "pending_device" ? "pending_device"
        : op.state === "delivered_uncertain" ? "delivered_uncertain"
        : op.state === "uncertain" ? "uncertain"
        : op.state === "cancelled" ? "cancelled" : "executed",
    };
  }

  /**
   * Claim idempotent pentru o aprobare nouă. Returnează aprobarea
   * existentă la retry (același payload), null dacă e acceptare nouă
   * (apelantul creează aprobarea cu ref_id-ul pre-generat).
   */
  private claimApproval(operationId: string, refId: string, tool: string,
                        payload: unknown, missionId: string | null,
                        deviceId?: string): Approval | null {
    const { op, created } = this.operations.claim({
      operation_id: operationId, kind: "approval", ref_id: refId, tool,
      payload_hash: payloadHash(payload), state: "awaiting_approval",
      mission_id: missionId, device_id: deviceId,
    });
    return created ? null : this.existingApproval(op);
  }

  private syncApprovalOp(p: PendingApproval, state: OperationState,
                         detail?: string): void {
    if (!p.operation_id) return;
    this.operations.update(p.operation_id, {
      approval_digest: p.digest,
      ...(detail !== undefined ? { detail: detail.slice(0, 300) } : {}),
    });
    this.operations.transition(p.operation_id, state);
  }

  private syncMissionOp(rec: MissionRecord, state: OperationState,
                        detail?: string): void {
    if (!rec.operation_id) return;
    this.operations.transition(rec.operation_id, state, detail);
  }

  /** Status per ID după reconectare (operation_id sau ref legacy). */
  operationStatus(idOrRef: string): OperationStatus | null {
    return this.operations.status(idOrRef);
  }

  /**
   * Anulare pe ID (operation_id sau ref legacy). Anularea NU aprobă nimic
   * și nu șterge istoria: starea terminală rămâne întrebabilă. Ce a
   * pornit deja (`executing`, misiune `running`) nu se pretinde anulat —
   * 409 cinstit. Livrat-incert se poate închide ca `cancelled` cu
   * `effect_uncertain`, fără re-livrare vreodată.
   */
  cancelOperation(idOrRef: string):
    { ok: true; operation: OperationStatus; replayed?: boolean }
    | { ok: false; code: string; http: number } {
    const op = this.operations.get(idOrRef);
    if (!op) return { ok: false, code: "NOT_FOUND", http: 404 };
    if (op.state === "cancelled") {
      return { ok: true, operation: this.operations.status(op.operation_id)!,
        replayed: true };
    }
    if (["done", "error", "rejected", "timeout", "uncertain"].includes(op.state)) {
      return { ok: false, code: "ALREADY_TERMINAL", http: 409 };
    }
    if (op.kind === "mission") {
      const rec = this.missions.get(op.ref_id);
      if (!rec || rec.state === "running"
          || rec.state === "approved_pending_exec") {
        return { ok: false, code: "NOT_CANCELLABLE", http: 409 };
      }
      // queued / awaiting_approval: anulăm și aprobările ei pending.
      for (const a of this.approvals.values()) {
        if (a.mission_id === rec.id && a.status === "pending") {
          if (a.timer) clearTimeout(a.timer);
          a.status = "cancelled"; a.exec_state = "cancelled";
          this.syncApprovalOp(a, "cancelled", "anulat odată cu misiunea");
          a.resolve?.(false);
        }
      }
      rec.state = "cancelled";
      this.syncMissionOp(rec, "cancelled", "anulat pe ID");
      this.events.append("mission:cancelled", { operation_id: op.operation_id },
        rec.id);
      this.persist();
      this.drainQueue();
      return { ok: true, operation: this.operations.status(op.operation_id)! };
    }
    const p = this.approvals.get(op.ref_id);
    if (!p) return { ok: false, code: "NOT_CANCELLABLE", http: 409 };
    if (p.exec_state === "executing" || op.state === "executing") {
      return { ok: false, code: "NOT_CANCELLABLE", http: 409 };
    }
    if (p.timer) clearTimeout(p.timer);
    const wasDelivered = p.exec_state === "delivered_uncertain";
    if (p.status === "pending") p.status = "cancelled";
    p.exec_state = "cancelled";
    if (wasDelivered) {
      this.operations.update(op.operation_id, { effect_uncertain: true });
    }
    this.syncApprovalOp(p, "cancelled", wasDelivered
      ? "anulat după livrare incertă; fără re-livrare"
      : "anulat pe ID înainte de efect");
    this.events.append("approval:cancelled",
      { id: p.id, operation_id: op.operation_id, delivered: wasDelivered },
      p.mission_id, p.id);
    this.publishStream("approval_cancelled", { id: p.id }, p.mission_id || null);
    this.persist();
    p.resolve?.(false); // bucla vie primește refuz, ca la reject/timeout
    return { ok: true, operation: this.operations.status(op.operation_id)! };
  }

  private settingsPath() { return join(this.cfg.dataDir, "settings.json"); }
  private loadSettings(): void {
    try {
      if (existsSync(this.settingsPath())) {
        const p = JSON.parse(readFileSync(this.settingsPath(), "utf8"));
        this.settings = { ...this.settings, ...p };
      }
    } catch { /* setări corupte: implicite */ }
    this.settings.budget_daily = this.budgetLimit;
  }
  identity() {
    return { name: this.settings.agent_name, vibe: this.settings.vibe, avatar: "🔱",
      model: this.cfg.model, model_mode: this.modelMode,
      budget_daily: this.budgetLimit, default_tier: this.settings.default_tier,
      artifacts: this.artifacts.list().length };
  }
  /** Schimbarea setărilor agentului trece prin poartă cu digest. */
  proposeSettings(input: Partial<typeof this.settings>, operationId?: string): Approval {
    const next = {
      agent_name: String(input.agent_name ?? this.settings.agent_name).slice(0, 60),
      vibe: String(input.vibe ?? this.settings.vibe).slice(0, 160),
      budget_daily: Math.max(1000, Math.min(5_000_000, Math.floor(Number(input.budget_daily ?? this.budgetLimit)) || this.budgetLimit)),
      default_tier: ["internal", "confidential", "secret"].includes(String(input.default_tier)) ? String(input.default_tier) : this.settings.default_tier,
    };
    const text = `settings_update\n---\nnume: ${next.agent_name}\nvibe: ${next.vibe}\nbuget zilnic: ${next.budget_daily}\ntier implicit: ${next.default_tier}`;
    const opId = resolveOperationId(operationId);
    const refId = randomUUID().slice(0, 8);
    const dup = this.claimApproval(opId, refId, "settings_update", next, null);
    if (dup) return dup;
    const p: PendingApproval = {
      id: refId, operation_id: opId, mission_id: "", tool: "settings_update",
      text, digest: sha256(text), created_at: nowIso(),
      expires_at: new Date(Date.now() + Math.max(this.cfg.approvalTimeoutMs, 10 * 60_000)).toISOString(),
      status: "pending", args: { ...next }, resolve: null, timer: null,
    };
    this.approvals.set(p.id, p); this.armApprovalTimer(p); this.persist();
    this.events.append("approval:created", { id: p.id, tool: p.tool }, null, p.id);
    this.publishStream("approval_created", { id: p.id, tool: p.tool, summary: approvalHumanSummary(p.tool, text) }, null);
    const { resolve: _r, timer: _t, ...rest } = p; return rest;
  }
  private applySettings(args: Record<string, unknown>): void {
    this.settings = {
      agent_name: String(args.agent_name ?? this.settings.agent_name),
      vibe: String(args.vibe ?? this.settings.vibe),
      budget_daily: Number(args.budget_daily ?? this.budgetLimit),
      default_tier: String(args.default_tier ?? this.settings.default_tier),
    };
    this.budgetLimit = this.settings.budget_daily;
    const tmp = this.settingsPath() + ".tmp";
    writeFileSync(tmp, JSON.stringify(this.settings, null, 1)); renameSync(tmp, this.settingsPath());
    this.events.append("settings:updated", { budget_daily: this.settings.budget_daily, default_tier: this.settings.default_tier });
  }

  /** Feed proactiv: carduri doar din stare reală, cu sursă, dedup pe zi. */
  generateFeed(): void {
    const health = this.memory.health();
    if (health.proposals_pending > 0) {
      this.features.addFeedCard("Propuneri de memorie în așteptare",
        `${health.proposals_pending} propuneri așteaptă decizia ta în app.`,
        "core: memory health");
    }
    const active = this.features.goals().filter((g) => g.state === "active");
    if (active.length) {
      this.features.addFeedCard("Obiective active",
        active.map((g) => `• ${g.title}`).join("\n"), "core: goals");
    }
    const jobs = this.features.jobs().filter((j) => j.enabled);
    if (jobs.length) {
      this.features.addFeedCard("Joburi programate active",
        jobs.map((j) => `• ${j.title} — la ${j.interval_minutes} min, următorul ${j.next_run_at}`).join("\n"),
        "core: jobs");
    }
    this.features.addFeedCard("Starea memoriei comune",
      `${this.memoryCount()} amintiri, health ${health.overall}/100, model ${this.modelMode}.`,
      "core: status");
  }

  runDueJobs(): void {
    if (this.closed) return;
    for (const job of this.features.dueJobs()) {
      this.features.markJobRun(job.id);
      this.events.append("job:run", { job_id: job.id, title: job.title }, null, job.id);
      this.publishStream("job_run", { job_id: job.id, title: job.title }, null);
      void this.runMission(job.mission_text, {}).catch(() => { /* coada preia */ });
    }
  }

  /** Crearea unui job trece prin poarta cu digest, ca orice efect persistent. */
  proposeJob(title: string, missionText: string, intervalMinutes: number,
             operationId?: string): Approval {
    const interval = Math.max(1, Math.min(10080, Math.floor(intervalMinutes) || 60));
    const text = `job_create „${title.slice(0, 120)}” la ${interval} min\n---\n${missionText.slice(0, 1000)}`;
    const opId = resolveOperationId(operationId);
    const refId = randomUUID().slice(0, 8);
    const dup = this.claimApproval(opId, refId, "job_create",
      { title: title.slice(0, 120), mission_text: missionText.slice(0, 1000), interval }, null);
    if (dup) return dup;
    const p: PendingApproval = {
      id: refId, operation_id: opId, mission_id: "", tool: "job_create",
      text, digest: sha256(text), created_at: nowIso(),
      expires_at: new Date(Date.now() + this.cfg.approvalTimeoutMs).toISOString(),
      status: "pending",
      args: { title: title.slice(0, 120), mission_text: missionText.slice(0, 1000),
        interval_minutes: interval },
      resolve: null, timer: null,
    };
    this.approvals.set(p.id, p);
    this.armApprovalTimer(p);
    this.persist();
    this.events.append("approval:created", { id: p.id, tool: p.tool, text_len: text.length }, null, p.id);
    this.publishStream("approval_created", { id: p.id, tool: p.tool, summary: approvalHumanSummary(p.tool, text) }, null);
    const { resolve: _r, timer: _t, ...rest } = p;
    return rest;
  }

  /**
   * Publicarea unui update APK trece prin poarta cu digest (felia A v0.9):
   * propunerea calculează sha256 din fișier și leagă în textul aprobat
   * versiunea + versionCode + hash + changelog. Manifestul devine vizibil
   * abia după aprobare; downgrade (versionCode <= publicat sau <= o
   * propunere pending) e refuzat aici și reverificat la execuție.
   */
  proposeUpdatePublish(input: {
    version?: unknown; versionCode?: unknown; changelog?: unknown; file?: unknown;
    operation_id?: string;
  }): { approval: Approval; candidate: Omit<PublishedUpdate, "published_at"> } {
    const v = validatePublishInput(input);
    // Retry idempotent ÎNAINTE de verificările de downgrade: după publicare
    // același payload ar părea downgrade, dar e aceeași operație acceptată.
    const opId = resolveOperationId(input.operation_id);
    const refId = randomUUID().slice(0, 8);
    const dup = this.claimApproval(opId, refId, "update_publish", v, null);
    if (dup) {
      const snap = this.operations.get(opId)?.snapshot as
        Omit<PublishedUpdate, "published_at"> | undefined;
      return { approval: dup, candidate: snap ?? {
        version: v.version, versionCode: v.versionCode, file: v.file,
        sha256: "", size: 0, changelog: v.changelog } };
    }
    let current: PublishedUpdate | null;
    let candidate: Omit<PublishedUpdate, "published_at">;
    let text: string;
    try {
    current = this.updates.published(); // corupt = fail-closed, aruncă
    if (current && v.versionCode <= current.versionCode) {
      throw new UpdateError("DOWNGRADE_REFUSED", 409,
        `versionCode ${v.versionCode} <= publicat ${current.versionCode} (${current.version}); downgrade refuzat`);
    }
    // Blochează downgrade-ul și față de o publicare aprobată dar
    // neexecutată (pending_exec/executing, ex. după restart fără resume).
    const pending = [...this.approvals.values()].find((a) =>
      a.tool === "update_publish"
      && (a.status === "pending"
        || (a.status === "approved"
          && (a.exec_state === "pending_exec" || a.exec_state === "executing")))
      && Number(a.args?.versionCode ?? 0) >= v.versionCode);
    if (pending) {
      throw new UpdateError("DOWNGRADE_REFUSED", 409,
        `există deja o publicare pending cu versionCode ${String(pending.args?.versionCode)} >= ${v.versionCode}`);
    }
    const apk = this.updates.readCandidate(v.file); // 404/400/413 din store
    candidate = {
      version: v.version, versionCode: v.versionCode, file: apk.file,
      sha256: apk.sha256, size: apk.size, changelog: v.changelog,
    };
    text = [
      `update_publish Hades ${v.version} (versionCode ${v.versionCode})`,
      "---",
      `Fișier: ${apk.file}`,
      `SHA-256: ${apk.sha256}`,
      `Mărime: ${apk.size} bytes`,
      current
        ? `Publicat curent: ${current.version} (versionCode ${current.versionCode})`
        : "Publicat curent: niciunul",
      "Changelog:",
      v.changelog || "—",
      "După aprobare manifestul devine vizibil în app; downgrade-ul e refuzat de core și de app.",
    ].join("\n");
    } catch (err) {
      // Refuz înainte de acceptare: cheia se eliberează, retry-ul corectat merge.
      this.operations.release(opId);
      throw err;
    }
    this.operations.update(opId, { snapshot: { ...candidate } });
    const p: PendingApproval = {
      id: refId, operation_id: opId, mission_id: "", tool: "update_publish",
      text, digest: sha256(text), created_at: nowIso(),
      // Publicarea e deliberată: Lord aprobă când vede, nu în 2 minute.
      expires_at: new Date(Date.now() + Math.max(this.cfg.approvalTimeoutMs, 24 * 3600_000)).toISOString(),
      status: "pending", args: { ...candidate }, resolve: null, timer: null,
    };
    this.approvals.set(p.id, p);
    this.armApprovalTimer(p);
    this.persist();
    this.events.append("update:publish_proposed",
      { id: p.id, version: v.version, version_code: v.versionCode, size: candidate.size }, null, p.id);
    this.publishStream("approval_created",
      { id: p.id, tool: p.tool, summary: approvalHumanSummary(p.tool, text) }, null);
    const { resolve: _r, timer: _t, ...approval } = p;
    return { approval, candidate };
  }

  /**
   * Execuția publicării aprobate. Re-verifică TOT ce a aprobat Lord:
   * fișierul de pe disc trebuie să aibă exact hash-ul din aprobare
   * (swap după propunere = refuz) și versionCode > publicat acum
   * (aprobare în ordine inversă nu poate face downgrade).
   */
  applyUpdatePublish(args: Record<string, unknown>): { ok: boolean; detail: string } {
    try {
      const version = String(args.version ?? "");
      const versionCode = Number(args.versionCode ?? 0);
      const file = String(args.file ?? "");
      const current = this.updates.published();
      if (current && versionCode <= current.versionCode) {
        throw new UpdateError("DOWNGRADE_REFUSED", 409,
          `versionCode ${versionCode} <= publicat ${current.versionCode}; publicarea aprobată nu mai e un upgrade`);
      }
      const apk = this.updates.readCandidate(file);
      if (apk.sha256 !== String(args.sha256 ?? "") || apk.size !== Number(args.size ?? -1)) {
        throw new UpdateError("APK_HASH_MISMATCH", 500,
          "fișierul APK s-a schimbat după propunere; hash-ul aprobat nu mai corespunde, nimic publicat");
      }
      const manifest: PublishedUpdate = {
        version, versionCode, file: apk.file, sha256: apk.sha256,
        size: apk.size, changelog: String(args.changelog ?? ""),
        published_at: nowIso(),
      };
      this.updates.writeManifest(manifest);
      this.events.append("update:published",
        { version, version_code: versionCode, size: apk.size }, null, null);
      this.publishStream("update_published",
        { version, versionCode, sha256: apk.sha256, size: apk.size }, null);
      return { ok: true, detail: `update ${version} (versionCode ${versionCode}) publicat, sha256 ${apk.sha256}` };
    } catch (err) {
      const code = err instanceof UpdateError ? err.code : "UPDATE_ERROR";
      const detail = err instanceof Error ? err.message : String(err);
      this.events.append("update:publish_refused", { code }, null, null);
      this.publishStream("update_publish_refused", { code }, null);
      return { ok: false, detail };
    }
  }

  close(): void {
    this.closed = true;
    if (this.jobTimer) clearInterval(this.jobTimer);
    this.stopReprobe();
    for (const p of this.approvals.values()) if (p.timer) clearTimeout(p.timer);
    if (this.sandboxRootFd !== null) {
      closeSync(this.sandboxRootFd);
      this.sandboxRootFd = null;
    }
    this.memory.close();
    this.events.close();
  }

  /** Tool-urile disponibile: delegate_to_pi doar când pi e configurat. */
  tools(): ToolDefinition[] {
    return this.cfg.piBin ? [...TOOLS, ...WEB_TOOLS, DELEGATE_TOOL] : [...TOOLS, ...WEB_TOOLS];
  }

  get maxOutputTokens(): number {
    return Math.min(2048, Math.max(512, Math.floor(this.contextTokens / 4)));
  }

  // ─── Stream live (felia Android 1): pub/sub + buffer pentru reconnect ───
  publishStream(type: string, data: Record<string, unknown> = {},
                missionId: string | null = this.missionId): StreamOut {
    const e: StreamOut = { seq: ++this.streamSeq, ts: nowIso(), type, mission_id: missionId, data };
    this.streamBuffer.push(e);
    if (this.streamBuffer.length > 300) this.streamBuffer.splice(0, this.streamBuffer.length - 300);
    for (const fn of this.streamListeners) { try { fn(e); } catch { /* listener mort */ } }
    return e;
  }
  subscribeStream(fn: (e: StreamOut) => void, since = 0): () => void {
    for (const e of this.streamBuffer) if (e.seq > since) fn(e);
    this.streamListeners.add(fn);
    return () => this.streamListeners.delete(fn);
  }
  get streamLastSeq(): number { return this.streamSeq; }

  // ─── Mâini device (felia Android 3): ecran citit + acțiuni prin poartă ───
  saveDeviceScreen(screen: DeviceScreen): { elements: number } {
    // Parolele nu ajung niciodată în core, chiar dacă un client greșește.
    screen.elements = screen.elements.slice(0, 300).map((e) => ({
      ...e, text: e.password ? "[parolă mascată]" : String(e.text ?? "").slice(0, 300),
      desc: String(e.desc ?? "").slice(0, 300),
    }));
    this.lastScreen = screen;
    this.events.append("device:screen_read",
      { device_id: screen.device_id, package: screen.package_name, elements: screen.elements.length });
    this.publishStream("device_screen", { elements: screen.elements.length, package_name: screen.package_name }, null);
    return { elements: screen.elements.length };
  }
  deviceScreen(): DeviceScreen | null { return this.lastScreen; }

  /** Inventarul real raportat de device (app la pornire/pairing). */
  saveAppInventory(deviceId: string, deviceName: string,
    apps: InstalledApp[]): { apps: number } {
    const clean = apps.slice(0, 1000)
      .filter((a) => /^[a-zA-Z][\w.]*$/.test(a.package_name))
      .map((a) => ({ label: String(a.label).slice(0, 80),
        package_name: a.package_name.slice(0, 120) }));
    this.appInventories.set(deviceId,
      { apps: clean, updated_at: nowIso(), device_name: deviceName });
    this.events.append("device:app_inventory",
      { device_id: deviceId, apps: clean.length });
    this.persist();
    return { apps: clean.length };
  }
  appInventory(deviceId: string) { return this.appInventories.get(deviceId); }

  /**
   * Acțiunea pe telefon e doar propusă: execuția cere aprobare cu digest.
   * Gate mâini (TOCTOU, verdict Gimi/Cue): aprobarea leagă destinatarul +
   * textul/payload-ul + efectul exact; la execuție app-ul recitește ecranul
   * și revalidează — orice diferență invalidează aprobarea și cere una nouă.
   */
  proposeDeviceAction(input: {
    action: "tap" | "swipe" | "open_app"; x?: number; y?: number; x2?: number; y2?: number;
    label?: string; device_id: string;
    recipient?: string; payload_text?: string; effect?: string; reason?: string;
    package_name?: string; operation_id?: string;
  }): Approval {
    const label = (input.label ?? "").trim().slice(0, 120);
    const recipient = (input.recipient ?? "").slice(0, 200);
    const payload = (input.payload_text ?? "").slice(0, 1000);
    const effect = (input.effect ?? (input.action === "tap" ? `tap pe „${label}”`
      : input.action === "open_app" ? `deschide aplicația „${label}” pe telefon` : "swipe")).slice(0, 200);
    const reason = (input.reason ?? "acțiune propusă din app, prin poartă").slice(0, 300);
    // B4 (Gimi gap 4): pachetul țintă e OBLIGATORIU și intră în card/digest.
    // Fără el gate-ul Android nu poate dovedi în ce aplicație aterizează
    // gestul — propunerea se respinge, nu se aprobă „în orb”.
    const packageName = (input.package_name ?? "").trim().slice(0, 120);
    if (!/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(packageName)) {
      throw new Error("package_name obligatoriu și valid (ex. com.whatsapp) pentru orice acțiune device");
    }
    // Tap fără label nu poate fi legat de un nod clicabil unic cu potrivire
    // exactă la execuție — coordonatele singure nu sunt o țintă aprobabilă.
    if (input.action === "tap" && !label) {
      throw new Error("tap: label obligatoriu (nodul clicabil exact aprobat)");
    }
    if (input.action === "open_app" && (!label || !recipient || !payload)) {
      throw new Error("open_app: label (nume app) + destinatar + payload (pachet exact) obligatorii");
    }
    const external = /send|pay|delete|trimite|pl[ăa]te|șterge|sterge|confirm/i.test(`${label} ${effect}`);
    if (external && (!recipient || !payload)) {
      throw new Error("acțiune cu efect extern: destinatarul și textul exact sunt obligatorii pentru aprobare");
    }
    const text = [
      input.action === "open_app"
        ? `device_action open_app „${label}” (${packageName})`
        : `device_action ${input.action} (${Math.round(input.x ?? 0)},${Math.round(input.y ?? 0)})${label ? ` pe „${label}”` : ""}`,
      `Destinatar: ${recipient || "—"}`,
      `Text exact: ${payload || "—"}`,
      `Efect: ${effect}`,
      `Motiv: ${reason}`,
      `Aplicație: ${packageName}`,
      "La execuție ecranul se recitește și se revalidează; orice diferență cere aprobare nouă.",
    ].join("\n");
    const opId = resolveOperationId(input.operation_id);
    const refId = randomUUID().slice(0, 8);
    const dup = this.claimApproval(opId, refId, "device_action",
      { action: input.action, x: input.x ?? 0, y: input.y ?? 0,
        x2: input.x2 ?? null, y2: input.y2 ?? null, label,
        device_id: input.device_id, recipient, payload_text: payload,
        effect, reason, package_name: packageName }, null, input.device_id);
    if (dup) return dup;
    const p: PendingApproval = {
      id: refId, operation_id: opId, mission_id: "", tool: "device_action",
      text, digest: sha256(text), created_at: nowIso(),
      expires_at: new Date(Date.now() + Math.max(this.cfg.approvalTimeoutMs, 10 * 60_000)).toISOString(),
      status: "pending",
      args: { action: input.action, x: input.x ?? 0, y: input.y ?? 0, x2: input.x2, y2: input.y2,
              label, device_id: input.device_id, recipient, payload_text: payload,
              effect, reason, package_name: packageName, external },
      resolve: null, timer: null,
    };
    this.approvals.set(p.id, p);
    this.armApprovalTimer(p);
    this.persist();
    this.events.append("device:action_proposed",
      { id: p.id, action: input.action, external }, null, p.id);
    this.publishStream("approval_created",
      { id: p.id, tool: p.tool, summary: approvalHumanSummary(p.tool, text) }, null);
    const { resolve: _r, timer: _t, ...rest } = p;
    return rest;
  }

  /**
   * Acțiuni aprobate pentru device (poll din app), livrate O SINGURĂ DATĂ:
   * poll-ul revendică acțiunea (`delivered_uncertain`, persistat ÎNAINTE
   * de răspuns), deci o deconectare după livrare nu o re-livrează la
   * reconectare — gestul nu se dublează. Starea rămâne întrebabilă per
   * ID; ACK-ul / invalidarea / anularea închid operația explicit.
   */
  pendingDeviceActions(deviceId: string): Approval[] {
    const claimable = [...this.approvals.values()]
      .filter((a) => a.tool === "device_action" && a.status === "approved"
        && a.exec_state === "pending_device"
        && (!deviceId || a.args?.device_id === deviceId));
    if (!claimable.length) return [];
    for (const a of claimable) {
      a.exec_state = "delivered_uncertain";
      if (a.operation_id) {
        const op = this.operations.get(a.operation_id);
        this.operations.update(a.operation_id,
          { deliveries: (op?.deliveries ?? 0) + 1 });
        this.syncApprovalOp(a, "delivered_uncertain",
          "livrată device-ului; ACK neprimit încă");
      }
      this.events.append("device:action_delivered",
        { id: a.id, operation_id: a.operation_id ?? null }, null, a.id);
    }
    this.persist(); // revendicarea e pe disc înainte ca răspunsul să plece
    return claimable.map(({ resolve: _r, timer: _t, ...rest }) => rest);
  }

  ackDeviceAction(id: string, ok: boolean, detail: string, deviceId: string,
    evidence?: { gesture_completed?: boolean; post_state_verified?: boolean;
                 post_package_name?: string }):
    { ok: true } | { ok: false; code: string; http: number } {
    const p = this.approvals.get(id);
    if (!p || p.tool !== "device_action") return { ok: false, code: "NOT_FOUND", http: 404 };
    // Doar device-ul destinatar (args.device_id) poate ACK-ui: alt device
    // primește 403 și acțiunea rămâne pending pentru țintă.
    if (String(p.args?.device_id ?? "") !== deviceId) {
      return { ok: false, code: "WRONG_DEVICE", http: 403 };
    }
    if (p.exec_state === "cancelled") return { ok: false, code: "CANCELLED", http: 409 };
    if (p.exec_state !== "pending_device" && p.exec_state !== "delivered_uncertain") {
      return { ok: false, code: "ALREADY_ACKED", http: 409 };
    }
    // B4: ACK de succes cere dovadă — callback-ul gestului (completed, nu
    // doar dispatch acceptat) + stare post-acțiune verificată pe ecranul
    // recitit, cu pachetul post-acțiune numit. Fără dovadă: 400 și acțiunea
    // rămâne pending (nu se consumă pe o afirmație neverificată).
    // ACK de eșec (ok=false) nu cere dovadă: consumă acțiunea, fără retry
    // care ar putea dubla efectul.
    if (ok && !(evidence?.gesture_completed === true
        && evidence?.post_state_verified === true
        && /^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/
          .test(String(evidence?.post_package_name ?? "").trim()))) {
      return { ok: false, code: "ACK_EVIDENCE_MISSING", http: 400 };
    }
    p.exec_state = "acked";
    this.syncApprovalOp(p, ok ? "done" : "error",
      ok ? "ACK cu dovadă de la device" : "ACK de eșec de la device");
    this.events.append("device:action_acked",
      { id, ok, gesture_completed: evidence?.gesture_completed === true,
        post_state_verified: evidence?.post_state_verified === true,
        post_package: String(evidence?.post_package_name ?? "").slice(0, 120) }, null, id);
    this.publishStream("device_action_acked", { id, ok, detail: detail.slice(0, 200) }, null);
    this.persist();
    return { ok: true };
  }

  /**
   * Revalidare eșuată la execuție (TOCTOU): aprobarea veche moare, execuția
   * NU are loc, și se naște o aprobare nouă cu destinatarul/textul curent
   * exact, citit de app de pe ecran. Nicio execuție pe aprobare veche.
   */
  invalidateDeviceAction(id: string, current: {
    recipient?: string; payload_text?: string; package_name?: string; detail?: string;
  }, deviceId: string):
    { ok: true; new_approval: Approval } | { ok: false; code: string; http: number } {
    const p = this.approvals.get(id);
    if (!p || p.tool !== "device_action") return { ok: false, code: "NOT_FOUND", http: 404 };
    // Ca la ACK: doar device-ul destinatar poate invalida; altul = 403,
    // acțiunea rămâne pending, nicio aprobare nouă nu se naște.
    if (String(p.args?.device_id ?? "") !== deviceId) {
      return { ok: false, code: "WRONG_DEVICE", http: 403 };
    }
    if (p.exec_state === "cancelled") return { ok: false, code: "CANCELLED", http: 409 };
    if (p.exec_state !== "pending_device" && p.exec_state !== "delivered_uncertain") {
      return { ok: false, code: "ALREADY_ACKED", http: 409 };
    }
    p.exec_state = "acked"; // consumată prin invalidare, niciodată executată
    this.syncApprovalOp(p, "cancelled", "invalidată la revalidare (TOCTOU)");
    const a = (p.args ?? {}) as Record<string, unknown>;
    this.events.append("device:action_invalidated",
      { id, detail: String(current.detail ?? "").slice(0, 200) }, null, id);
    this.publishStream("device_action_invalidated", { id }, null);
    this.persist();
    const fresh = this.proposeDeviceAction({
      action: a.action === "swipe" ? "swipe" : a.action === "open_app" ? "open_app" : "tap",
      x: Number(a.x ?? 0), y: Number(a.y ?? 0),
      x2: typeof a.x2 === "number" ? a.x2 : undefined,
      y2: typeof a.y2 === "number" ? a.y2 : undefined,
      label: String(a.label ?? ""), device_id: String(a.device_id ?? ""),
      // Valori curente goale (ecran necitiibil / fereastră pierdută) NU
      // suprascriu aprobarea veche: noua aprobare păstrează destinatarul,
      // textul și pachetul aprobate, iar cardul arată că ecranul s-a
      // schimbat — revalidarea la execuție prinde din nou orice diferență.
      recipient: (current.recipient ?? "").trim() || String(a.recipient ?? ""),
      payload_text: (current.payload_text ?? "").trim() || String(a.payload_text ?? ""),
      effect: String(a.effect ?? ""),
      package_name: (current.package_name ?? "").trim() || String(a.package_name ?? ""),
      reason: `revalidare la execuție: ecranul s-a schimbat față de aprobarea ${id}; aprobare nouă cerută`,
    });
    return { ok: true, new_approval: fresh };
  }

  // ─── Persistență: misiuni + aprobări + contoare (JSON atomic) ───
  private statePath() { return join(this.cfg.dataDir, "state.json"); }

  private persist(): void {
    if (this.closed) return;
    const activeMissions = [...this.missions.values()]
      .filter((m) => m.state !== "done" && m.state !== "error"
        && m.state !== "cancelled");
    const state = {
      version: 4,
      // Registrul idempotent: inclusiv terminale (retenție plafonată),
      // ca statusul per ID să supraviețuiască deconectării/restartului.
      operations: this.operations.serialize(),
      approvals: [...this.approvals.values()]
        .filter((a) => a.status === "pending"
          || (a.status === "approved"
            && (a.exec_state === "pending_exec" || a.exec_state === "executing"
              || a.exec_state === "pending_device"
              || a.exec_state === "delivered_uncertain")))
        .map(({ resolve: _r, timer: _t, ...rest }) => rest),
      missions: activeMissions,
      // Compat cititori vechi: coada = misiunile queued.
      queue: activeMissions.filter((m) => m.state === "queued")
        .map((m) => ({ id: m.id, text: m.text, queued_at: m.queued_at })),
      tokens: this.tokens,
      budgetUsed: this.budgetUsed,
      budget_day: this.budgetDay,
      lastResult: this.lastResult,
      compactions: this.compactions,
      conversations: this.features.conversations().conversations.length,
      active_conversation_id: this.features.activeId(),
      goals_active: this.features.goals().filter((g) => g.state === "active").length,
      jobs_enabled: this.features.jobs().filter((j) => j.enabled).length,
      events_checkpoint: this.eventsCheckpoint,
      events_integrity: this.eventsIntegrity,
      app_inventories: Object.fromEntries(this.appInventories),
      provider_budgets: this.providerBudgets.snapshot(),
    };
    const tmp = this.statePath() + ".tmp";
    writeFileSync(tmp, JSON.stringify(state, null, 1));
    renameSync(tmp, this.statePath());
  }

  private armApprovalTimer(p: PendingApproval): void {
    const ms = Math.max(0, Date.parse(p.expires_at) - Date.now());
    p.timer = setTimeout(() => {
      if (p.status !== "pending") return;
      p.status = "timeout";
      this.syncApprovalOp(p, "timeout", "aprobare expirată (timeout = refuz)");
      this.events.append("approval:timeout", { id: p.id }, p.mission_id, p.id);
      const rec = this.missions.get(p.mission_id);
      if (rec && rec.state === "awaiting_approval" && p.resolve) rec.state = "running";
      this.persist();
      p.resolve?.(false);
    }, ms);
    (p.timer as unknown as { unref?: () => void }).unref?.();
  }

  private loadState(): void {
    if (!existsSync(this.statePath())) {
      this.eventsCheckpoint = this.events.checkpoint();
      return;
    }
    try {
      const state = JSON.parse(readFileSync(this.statePath(), "utf8")) as {
        approvals?: Approval[]; queue?: QueuedMission[]; missions?: MissionRecord[];
        operations?: unknown;
        events_integrity?: { ok: boolean; reason?: string };
        tokens?: MeowCore["tokens"]; budgetUsed?: number; budget_day?: string;
        lastResult?: MeowCore["lastResult"]; compactions?: number;
        events_checkpoint?: EventsCheckpoint;
        provider_budgets?: Record<string, { day: string; used: number }>;
        app_inventories?: Record<string,
          { apps: InstalledApp[]; updated_at: string; device_name: string }>;
      };
      if (state.provider_budgets) this.providerBudgets.restore(state.provider_budgets);
      for (const [id, inv] of Object.entries(state.app_inventories ?? {})) {
        if (Array.isArray(inv?.apps)) this.appInventories.set(id, inv);
      }
      if (state.tokens) this.tokens = state.tokens;
      if (typeof state.compactions === "number") this.compactions = state.compactions;
      if (state.lastResult) { this.lastResult = state.lastResult; this.missionState = "done"; }
      // Buget: fără budget_day (state vechi, cumulativ) = reset la upgrade.
      if (state.budget_day === dayKey() && typeof state.budgetUsed === "number") {
        this.budgetUsed = state.budgetUsed;
        this.budgetDay = state.budget_day;
      } else {
        this.budgetUsed = 0;
        this.budgetDay = dayKey();
      }
      // Checkpoint events: verificat la boot, trunchierea se spune cinstit.
      // Integritatea falsă NU se auto-vindecă la restart: un boot care doar
      // „trece” nu anulează un fals persistat; doar un verify fals nou
      // actualizează reason. (Scris înapoi de persist(), ca să rămână pe disc.)
      const persistedIntegrity = state.events_integrity;
      if (persistedIntegrity && persistedIntegrity.ok === false) {
        this.eventsIntegrity = { ok: false, reason: persistedIntegrity.reason };
      }
      if (state.events_checkpoint) {
        const v = this.events.verify(state.events_checkpoint);
        if (!v.ok) this.eventsIntegrity = { ok: false, reason: v.reason };
        else if (!persistedIntegrity || persistedIntegrity.ok !== false) {
          this.eventsIntegrity = { ok: true };
        }
        if (!v.ok) {
          this.events.append("core:events_integrity_failed",
            { reason: v.reason ?? "unknown", checkpoint_count: state.events_checkpoint.count });
        }
      }
      this.eventsCheckpoint = this.events.checkpoint();

      // Misiuni: format nou, cu fallback la coada veche.
      const records: MissionRecord[] = Array.isArray(state.missions)
        ? state.missions
        : (Array.isArray(state.queue) ? state.queue : []).map((q) => ({
            id: q.id, text: q.text, state: "queued" as const, queued_at: q.queued_at,
          }));
      for (const rec of records) this.missions.set(rec.id, rec);
      this.operations.restore(state.operations);
      // Legacy (state v3, fără registru): sintetizăm operații pentru
      // misiunile/aprobările restaurate, ca ID-urile lor să rămână
      // întrebabile și după upgrade.
      for (const rec of records) {
        if (!rec.operation_id) rec.operation_id = resolveOperationId();
        if (!this.operations.get(rec.operation_id)) {
          this.operations.claim({
            operation_id: rec.operation_id, kind: "mission", ref_id: rec.id,
            payload_hash: payloadHash({ text: rec.text }),
            state: rec.state === "queued" ? "queued" : "running",
            mission_id: rec.id,
          });
        }
      }

      // Efecte dovedit idempotente: reluarea după crash în `executing`
      // nu dublează (același conținut / ID determinist / verificare hash).
      const SAFE_REEXEC = new Set(["write_file", "file_edit", "memory_proposal",
        "settings_update", "update_publish", "job_create", "create_artifact"]);
      let restored = 0, expired = 0, pendingExec = 0;
      for (const a of Array.isArray(state.approvals) ? state.approvals : []) {
        if (!a.operation_id) a.operation_id = resolveOperationId();
        if (!this.operations.get(a.operation_id)) {
          this.operations.claim({
            operation_id: a.operation_id, kind: "approval", ref_id: a.id,
            tool: a.tool, payload_hash: payloadHash({ digest: a.digest }),
            state: a.status === "pending" ? "awaiting_approval"
              : a.exec_state === "pending_device" ? "pending_device"
              : a.exec_state === "delivered_uncertain" ? "delivered_uncertain"
              : "approved_pending_exec",
            mission_id: a.mission_id || null, approval_digest: a.digest,
            device_id: typeof a.args?.device_id === "string"
              ? a.args.device_id : undefined,
          });
        }
        if (a.status === "approved" && a.exec_state === "executing") {
          const p: PendingApproval = { ...a, resolve: null, timer: null };
          if (SAFE_REEXEC.has(a.tool)) {
            // Efect idempotent: se reia la boot ca pending_exec.
            p.exec_state = "pending_exec";
            this.approvals.set(p.id, p);
            this.syncApprovalOp(p, "approved_pending_exec",
              "crash în executing; efect idempotent, reluare sigură");
            pendingExec++;
          } else {
            // Livrare incertă: efectul poate să fi avut loc. NU se
            // re-execută; starea rămâne identificabilă per ID.
            p.exec_state = "uncertain";
            this.approvals.set(p.id, p);
            this.operations.update(a.operation_id, { effect_uncertain: true });
            this.syncApprovalOp(p, "uncertain",
              "crash în executing; efect incert, fără re-execuție automată");
            this.events.append("approval:uncertain_after_restart",
              { id: a.id, tool: a.tool }, a.mission_id, a.id);
          }
          continue;
        }
        if (a.status === "approved"
            && (a.exec_state === "pending_exec" || a.exec_state === "pending_device"
              || a.exec_state === "delivered_uncertain")) {
          const p: PendingApproval = { ...a, resolve: null, timer: null };
          this.approvals.set(p.id, p);
          pendingExec++;
          continue;
        }
        if (a.status !== "pending") continue;
        const expMs = Date.parse(a.expires_at);
        if (Number.isNaN(expMs) || expMs <= Date.now()) {
          expired++;
          this.operations.transition(a.operation_id, "timeout",
            "aprobare expirată la restart (timeout = refuz)");
          this.events.append("approval:timeout", { id: a.id, restored: true }, a.mission_id, a.id);
          continue;
        }
        const p: PendingApproval = { ...a, resolve: null, timer: null };
        this.approvals.set(p.id, p);
        this.armApprovalTimer(p);
        restored++;
      }

      // Crash-consistency: starea persistată decide reluarea.
      for (const rec of this.missions.values()) {
        const hasUncertain = [...this.approvals.values()]
          .some((a) => a.mission_id === rec.id && a.exec_state === "uncertain");
        if (hasUncertain) {
          // Misiunea nu se reia: modelul ar putea cere din nou efectul
          // incert și l-ar dubla. Eroare identificabilă per ID.
          rec.state = "error";
          this.syncMissionOp(rec, "uncertain",
            "efect aprobat incert după crash; misiune nereluată");
          this.missionState = "error";
          this.lastResult = {
            text: "Efect aprobat cu rezultat incert după restart; nu s-a re-executat nimic. Verifică statusul operației per ID.",
            stopReason: "uncertain_effect", totalTokens: 0, finished_at: nowIso(),
          };
          continue;
        }
        const hasPending = [...this.approvals.values()]
          .some((a) => a.mission_id === rec.id && a.status === "pending");
        const hasPendingExec = [...this.approvals.values()]
          .some((a) => a.mission_id === rec.id && a.exec_state === "pending_exec");
        if (hasPendingExec) { rec.state = "approved_pending_exec"; continue; }
        if (hasPending) { rec.state = "awaiting_approval"; continue; }
        if (rec.state === "running" || rec.state === "awaiting_approval"
            || rec.state === "approved_pending_exec") {
          if (rec.resumed) {
            rec.state = "error";
            this.missionState = "error";
            this.lastResult = {
              text: `Misiunea reluată după crash a căzut din nou și nu se mai reia: ${rec.text.slice(0, 200)}`,
              stopReason: "fatal_error", totalTokens: 0, finished_at: nowIso(),
            };
            this.events.append("mission:resume_exhausted", { resumed: true }, rec.id);
          } else {
            rec.state = "queued";
            rec.resumed = true;
            this.events.append("mission:resumed", { resumed: true }, rec.id);
          }
        }
      }
      if (restored || expired || pendingExec || this.missions.size) {
        this.events.append("core:state_restored",
          { approvals: restored, expired, pending_exec: pendingExec, missions: this.missions.size });
      }
      this.persist();
    } catch (err) {
      this.events.append("core:state_load_error", { error: String(err).slice(0, 300) });
    }
  }

  /**
   * Boot: execută aprobările aprobate dar neexecutate (idempotent), apoi
   * pornește coada (inclusiv misiunile reluate după crash).
   */
  resume(): void {
    void (async () => {
      for (const p of [...this.approvals.values()]) {
        if (p.status === "approved" && p.exec_state === "pending_exec") {
          await this.executeRestoredApproval(p);
        }
      }
      this.drainQueue();
    })();
  }

  private drainQueue(): void {
    if (this.missionState === "running" || this.closed) return;
    const next = [...this.missions.values()].find((m) => m.state === "queued");
    if (!next) return;
    // Starea running e persistată ÎNAINTE de start: crash-ul nu pierde misiunea.
    next.state = "running";
    next.started_at = nowIso();
    this.syncMissionOp(next, "running");
    this.persist();
    void this.startMission(next);
  }

  /** Buget cu reset zilnic: la schimbarea zilei, contorul pornește de la 0. */
  rollBudgetIfNewDay(now = new Date()): boolean {
    const today = dayKey(now);
    if (today === this.budgetDay) return false;
    this.budgetDay = today;
    this.budgetUsed = 0;
    this.events.append("budget:reset", { day: today, limit: this.budgetLimit });
    this.persist();
    return true;
  }

  // ─── Model: probe + re-probe când mock-ul e din eșec, nu forțat ───
  async probeModel(): Promise<void> {
    if (this.cfg.forceMock) { this.modelMode = "mock"; return; }
    const ok = await this.pingModel();
    const prev = this.modelMode;
    this.modelMode = ok ? "local" : "mock";
    this.events.append("core:model_probe",
      { mode: this.modelMode, base_url: this.cfg.modelBaseUrl, model: this.cfg.model });
    if (this.modelMode === "mock") this.startReprobe();
    else if (prev === "mock") this.stopReprobe();
  }

  private async pingModel(): Promise<boolean> {
    try {
      const r = await fetch(`${this.cfg.modelBaseUrl}/models`, {
        signal: AbortSignal.timeout(2000),
        headers: this.cfg.modelApiKey ? { authorization: `Bearer ${this.cfg.modelApiKey}` } : {},
      });
      return r.ok;
    } catch {
      return false;
    }
  }

  private startReprobe(): void {
    if (this.cfg.forceMock || this.reprobeTimer || this.closed) return;
    const ms = this.cfg.reprobeMs ?? 30_000;
    this.reprobeTimer = setInterval(() => {
      void (async () => {
        if (this.modelMode === "local") { this.stopReprobe(); return; }
        if (await this.pingModel()) {
          this.modelMode = "local";
          this.stopReprobe();
          this.events.append("core:model_recovered", { mode: "local", model: this.cfg.model });
        }
      })();
    }, ms);
    (this.reprobeTimer as unknown as { unref?: () => void }).unref?.();
  }

  private stopReprobe(): void {
    if (this.reprobeTimer) clearInterval(this.reprobeTimer);
    this.reprobeTimer = null;
  }

  /** Alertă cinstită în status: mock neforțat = modelul local e jos. */
  get modelAlert(): string | null {
    if (this.modelMode !== "mock" || this.cfg.forceMock) return null;
    return "model local indisponibil — răspunsuri mock marcate, re-probe automat";
  }

  // ─── Sandbox sigur ───
  private hasSecureSandboxSupport(): boolean {
    const fdRoot = process.platform === "linux" ? "/proc/self/fd" : "/dev/fd";
    return process.platform !== "win32"
      && typeof fsConstants.O_DIRECTORY === "number"
      && typeof fsConstants.O_NOFOLLOW === "number"
      && existsSync(fdRoot);
  }

  private sandboxDirectoryFlags(): { directory: number; noFollow: number } {
    const directory = fsConstants.O_DIRECTORY;
    const noFollow = fsConstants.O_NOFOLLOW;
    if (this.sandboxRootFd === null && this.sandboxUnavailableReason) {
      throw new Error(this.sandboxUnavailableReason);
    }
    if (process.platform === "win32" || typeof directory !== "number" || typeof noFollow !== "number") {
      throw new Error("BLOCKED: filesystem-ul nu oferă operații sandbox sigure cu descriptor");
    }
    return { directory: fsConstants.O_RDONLY | directory | noFollow, noFollow };
  }

  private sandboxFdPath(fd: number): string {
    const fdRoot = process.platform === "linux" ? "/proc/self/fd" : "/dev/fd";
    if (!existsSync(fdRoot)) throw new Error("BLOCKED: lipsește suportul descriptorelor de fișier");
    return `${fdRoot}/${fd}`;
  }

  /** Securely create/open the configured root by walking from / without following symlinks. */
  private openSandboxRoot(rootPath: string): number {
    const { directory } = this.sandboxDirectoryFlags();
    const absolute = resolve(rootPath);
    if (absolute === sep) throw new Error("BLOCKED: rădăcina sandbox-ului nu poate fi / ");
    let current = openSync(sep, directory);
    try {
      for (const part of absolute.split(sep).filter(Boolean)) {
        const path = `${this.sandboxFdPath(current)}/${part}`;
        try { mkdirSync(path, { mode: 0o700 }); }
        catch (error) {
          if (!(typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST")) throw error;
        }
        // Compare the entry around open; swaps observed during this step fail closed.
        // An actor able to replace it before the first sample remains out of scope.
        const before = lstatSync(path);
        if (before.isSymbolicLink() || !before.isDirectory()) {
          throw new Error("BLOCKED: componentul rădăcinii sandbox nu este director fără symlink");
        }
        const next = openSync(path, directory);
        let verified = false;
        try {
          const opened = fstatSync(next);
          const after = lstatSync(path);
          if (!opened.isDirectory() || after.isSymbolicLink()
            || before.dev !== after.dev || before.ino !== after.ino
            || opened.dev !== after.dev || opened.ino !== after.ino) {
            throw new Error("BLOCKED: componentul rădăcinii sandbox s-a schimbat în timpul deschiderii");
          }
          verified = true;
        } finally {
          if (!verified) closeSync(next);
        }
        const previous = current;
        current = next;
        closeSync(previous);
      }
      return current;
    } catch (error) {
      try { closeSync(current); } catch { /* descriptor-ul poate fi deja închis */ }
      throw error;
    }
  }

  private requireSandboxRoot(): number {
    if (this.sandboxRootFd === null) {
      throw new Error(this.sandboxUnavailableReason ?? "BLOCKED: rădăcina sandbox nu este disponibilă");
    }
    return this.sandboxRootFd;
  }

  private sandboxLocation(rel: string): string[] {
    if (!rel || rel.includes("\0")) throw new Error("cale goală");
    if (isAbsolute(rel)) throw new Error(`BLOCKED: cale în afara sandbox-ului: ${rel}`);
    const subpath = normalize(rel);
    if (subpath === ".." || subpath.startsWith(".." + sep) || isAbsolute(subpath)) {
      throw new Error(`BLOCKED: cale în afara sandbox-ului: ${rel}`);
    }
    return subpath === "." ? [] : subpath.split(sep).filter(Boolean);
  }

  /** Duplicate the pinned root descriptor, then descend without following links. */
  private openSandboxDirectory(parts: string[], create = false): number {
    const { directory } = this.sandboxDirectoryFlags();
    let current = openSync(`${this.sandboxFdPath(this.requireSandboxRoot())}/.`, directory);
    try {
      for (const part of parts) {
        const path = `${this.sandboxFdPath(current)}/${part}`;
        if (create) {
          try { mkdirSync(path, { mode: 0o700 }); }
          catch (error) {
            if (!(typeof error === "object" && error !== null && "code" in error && error.code === "EEXIST")) throw error;
          }
        }
        const next = openSync(path, directory);
        const previous = current;
        current = next;
        closeSync(previous);
      }
      return current;
    } catch (error) {
      try { closeSync(current); } catch { /* descriptor-ul poate fi deja închis */ }
      throw error;
    }
  }

  private openSandboxFile(parts: string[], flags: number): number {
    const { noFollow } = this.sandboxDirectoryFlags();
    const parents = parts.slice(0, -1);
    const name = parts[parts.length - 1];
    if (!name) throw new Error("BLOCKED: calea trebuie să indice un fișier din sandbox");
    const parentFd = this.openSandboxDirectory(parents);
    try {
      return openSync(`${this.sandboxFdPath(parentFd)}/${name}`, flags | noFollow, 0o600);
    } finally {
      closeSync(parentFd);
    }
  }

  /** Atomic visibility only (no fsync/crash-durability promise); preserves rwx bits, not inode metadata. */
  private writeSandboxFile(
    parts: string[],
    content: string,
    operations: {
      setMode?: typeof fchmodSync;
      closeTemp?: typeof closeSync;
      closeParent?: typeof closeSync;
    } = {},
  ): void {
    const setMode = operations.setMode ?? fchmodSync;
    const closeTemp = operations.closeTemp ?? closeSync;
    const closeParent = operations.closeParent ?? closeSync;
    const { noFollow } = this.sandboxDirectoryFlags();
    const name = parts[parts.length - 1];
    if (!name) throw new Error("BLOCKED: calea trebuie să indice un fișier din sandbox");
    const parentFd = this.openSandboxDirectory(parts.slice(0, -1), true);
    const target = `${this.sandboxFdPath(parentFd)}/${name}`;
    const temporary = `${this.sandboxFdPath(parentFd)}/.hades-write-${randomUUID()}.tmp`;
    let fd: number | null = null;
    let preserveMode: number | null = null;
    try {
      try {
        const existing = lstatSync(target);
        if (existing.isSymbolicLink()) throw new Error("BLOCKED: ținta este symlink");
        if (!existing.isFile()) throw new Error("BLOCKED: ținta nu este fișier regulat");
        if (existing.nlink !== 1) throw new Error("BLOCKED: ținta este hardlink");
        preserveMode = existing.mode & 0o777;
      } catch (error) {
        if (!(typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT")) throw error;
      }
      fd = openSync(temporary,
        fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | noFollow, 0o600);
      const tempFile = fstatSync(fd);
      if (!tempFile.isFile() || tempFile.nlink !== 1) throw new Error("BLOCKED: fișierul temporar nu este privat");
      writeFileSync(fd, content);
      // Modul se aplică fișierului temporar înainte de publicare. Dacă chmod eșuează,
      // rename nu s-a produs încă și ținta veche rămâne intactă.
      if (preserveMode !== null) setMode(fd, preserveMode);
      // Orice eroare la închiderea fișierului temporar apare înainte de commit.
      // Nu reluăm close după o eroare: POSIX poate să fi eliberat deja descriptorul.
      const tempFd = fd;
      fd = null;
      closeTemp(tempFd);
      renameSync(temporary, target);
    } catch (error) {
      if (fd !== null) { try { closeSync(fd); } catch { /* descriptor-ul poate fi deja închis */ } }
      try { unlinkSync(temporary); } catch { /* nu s-a creat sau a fost deja redenumit */ }
      throw error;
    } finally {
      // Descriptorul părinte trebuie să rămână deschis pentru rename; o eroare
      // de cleanup nu trebuie să raporteze eșec după ce ținta a fost publicată.
      try { closeParent(parentFd); } catch { /* cleanup only; nu masca rezultatul operației */ }
    }
  }

  /** Efecte jurnalizate: un singur efect per aprobare, chiar după crash. */
  private static JOURNALED = new Set([
    "write_file", "create_artifact", "job_create", "update_publish", "memory_proposal",
  ]);

  private async executeTool(tc: ToolCall): Promise<{ output: string; isError: boolean; durationMs: number }> {
    const approvalId = typeof tc.arguments._approval_id === "string"
      ? tc.arguments._approval_id : null;
    if (approvalId && MeowCore.JOURNALED.has(tc.name)) {
      const { _approval_id: _a, _digest: _d, ...args } = tc.arguments;
      const argsHash = sha256(JSON.stringify({ tool: tc.name, args }));
      const started = Date.now();
      try {
        const r = await this.effectJournal.executeOnce(
          { approvalId, tool: tc.name, argsHash },
          async () => {
            const inner = await this.executeToolInner(tc);
            if (inner.isError) throw new Error(inner.output);
            return inner.output;
          });
        if (r.state === "uncertain") {
          return { output: `Efect incert pentru aprobarea ${approvalId}: poate s-a produs deja; nu s-a re-executat.`,
            isError: true, durationMs: Date.now() - started };
        }
        return { output: r.result ?? "", isError: false, durationMs: Date.now() - started };
      } catch (err) {
        return { output: String(err instanceof Error ? err.message : err),
          isError: true, durationMs: Date.now() - started };
      }
    }
    return this.executeToolInner(tc);
  }

  private async executeToolInner(tc: ToolCall): Promise<{ output: string; isError: boolean; durationMs: number }> {
    const start = Date.now();
    const cap = (output: string) => output.length > MAX_TOOL_OUTPUT_CHARS
      ? output.slice(0, MAX_TOOL_OUTPUT_CHARS) + `\n[trunchiat: ${output.length} caractere total]`
      : output;
    try {
      if (tc.name === "list_files") {
        const parts = this.sandboxLocation(String(tc.arguments.path ?? "."));
        const dirFd = this.openSandboxDirectory(parts);
        try {
          const names = readdirSync(this.sandboxFdPath(dirFd), { withFileTypes: true }).slice(0, 200)
            .map((d) => (d.isDirectory() ? d.name + "/" : d.name));
          return { output: cap(names.length ? names.join("\n") : "(sandbox gol)"), isError: false, durationMs: Date.now() - start };
        } finally {
          closeSync(dirFd);
        }
      }
      if (tc.name === "read_file") {
        const parts = this.sandboxLocation(String(tc.arguments.path ?? ""));
        const fd = this.openSandboxFile(parts, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK);
        try {
          const file = fstatSync(fd);
          if (!file.isFile()) throw new Error("BLOCKED: ținta nu este fișier regulat");
          if (file.nlink !== 1) throw new Error("BLOCKED: fișierul este hardlink");
          if (file.size > MAX_FILE_BYTES) throw new Error("fișier prea mare pentru citire (>64KB)");
          return { output: cap(readFileSync(fd, "utf8")), isError: false, durationMs: Date.now() - start };
        } finally {
          closeSync(fd);
        }
      }
      if (tc.name === "write_file") {
        const parts = this.sandboxLocation(String(tc.arguments.path ?? ""));
        const content = String(tc.arguments.content ?? "");
        if (Buffer.byteLength(content) > MAX_FILE_BYTES) throw new Error("conținut prea mare (>64KB)");
        this.writeSandboxFile(parts, content); // scriere atomică, fără urmarea linkurilor
        return { output: `scris ${tc.arguments.path} (${Buffer.byteLength(content)} bytes)`, isError: false, durationMs: Date.now() - start };
      }

      if (tc.name === "file_edit") {
        // CAS: propunerea se recalculează la execuție din args aprobate;
        // dacă fișierul s-a schimbat, old_text/hash nu mai potrivesc = refuz.
        const proposal = proposeEdit(this.cfg.sandboxDir,
          String(tc.arguments.path ?? ""), String(tc.arguments.old_text ?? ""),
          String(tc.arguments.new_text ?? ""));
        if (typeof tc.arguments._digest === "string" && tc.arguments._digest !== proposal.digest)
          throw new Error("CAS: fișierul s-a schimbat între propunere și execuție; aprobare veche invalidată, 0 scrieri");
        const r = executeEdit(this.cfg.sandboxDir, proposal);
        this.events.append("file:edited", { path: r.path, digest: r.digest.slice(0, 16) }, this.missionId);
        return { output: `editat ${r.path} (${r.bytesWritten} bytes)\n${proposal.diff}`, isError: false, durationMs: Date.now() - start };
      }
      if (tc.name === "read_image") {
        const parts = this.sandboxLocation(String(tc.arguments.path ?? ""));
        const fd = this.openSandboxFile(parts, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK);
        try {
          const file = fstatSync(fd);
          if (!file.isFile() || file.nlink !== 1) throw new Error("BLOCKED: nu e fișier regulat unic");
          if (file.size > 4 * 1024 * 1024) throw new Error("imagine prea mare (>4MB)");
          const buf = readFileSync(fd);
          const info = imageInfo(buf);
          const vision = this.providers.find((x) => x.enabled && x.supportsVision);
          if (!vision) return { output: `imagine ${tc.arguments.path}: ${info.format} ${info.width}x${info.height}, ${buf.length} bytes. Niciun provider cu viziune configurat — nu pot descrie conținutul, refuz cinstit. Configurează un provider supportsVision în providers.json.`, isError: false, durationMs: Date.now() - start };
          return { output: `imagine ${tc.arguments.path}: ${info.format} ${info.width}x${info.height}, ${buf.length} bytes; provider viziune disponibil: ${vision.id} (descrierea cere misiune [cloud:${vision.id}] cu imaginea atașată — neimplementat în bucla text)`, isError: false, durationMs: Date.now() - start };
        } finally { closeSync(fd); }
      }
      if (tc.name === "web_search") {
        const q = String(tc.arguments.query ?? "").slice(0, 300);
        const results = await webSearch(q, { ...(this.cfg.webFetchFn ? { fetchFn: this.cfg.webFetchFn as never } : {}), ...(this.cfg.webResolveDns ? { resolveDns: this.cfg.webResolveDns } : {}) });
        this.events.append("web:search", { query_len: q.length, results: results.length }, this.missionId);
        const out = results.length
          ? results.map((r, i) => `${i + 1}. ${r.title}\n   ${r.url}\n   ${r.snippet}`).join("\n")
          : "(niciun rezultat)";
        return { output: cap(`Rezultate web pentru „${q}” (citează sursele):\n${out}`), isError: false, durationMs: Date.now() - start };
      }
      if (tc.name === "web_fetch") {
        const url = String(tc.arguments.url ?? "");
        validatePublicUrl(url); // SSRF respins înainte de orice cerere
        const r = await webFetch(url, { ...(this.cfg.webFetchFn ? { fetchFn: this.cfg.webFetchFn as never } : {}), ...(this.cfg.webResolveDns ? { resolveDns: this.cfg.webResolveDns } : {}) });
        this.events.append("web:fetch", { url: r.url.slice(0, 200), chars: r.text.length, truncated: r.truncated }, this.missionId);
        return { output: cap(`Sursa: ${r.url}\nTitlu: ${r.title}\n---\n${r.text}`), isError: false, durationMs: Date.now() - start };
      }
      if (tc.name === "github_search") {
        const q = String(tc.arguments.query ?? "").slice(0, 200);
        const out = await this.githubSearch(q);
        this.events.append("github:search", { query_len: q.length }, this.missionId);
        return { output: cap(out), isError: false, durationMs: Date.now() - start };
      }
      if (tc.name === "create_artifact") {
        const meta = this.artifacts.create({
          // Determinist din ID-ul apelului/aprobării: reluarea nu dublează.
          id: sha256(tc.id).slice(0, 12),
          title: String(tc.arguments.title ?? "Artefact"),
          markdown: String(tc.arguments.text ?? ""),
          kind: (["card", "page", "note"].includes(String(tc.arguments.kind)) ? String(tc.arguments.kind) : "card") as never,
        });
        this.events.append("artifact:created", { id: meta.id, title: meta.title }, this.missionId);
        this.publishStream("artifact_created", { id: meta.id, title: meta.title }, this.missionId);
        return { output: `artefact creat: ${meta.id} „${meta.title}” (${meta.size} bytes), vizibil în app la Mai mult → Artefacte`, isError: false, durationMs: Date.now() - start };
      }
      if (tc.name === "delegate_to_pi") {
        const output = await this.runDelegate(String(tc.arguments.task ?? ""));
        return { output: cap(output), isError: false, durationMs: Date.now() - start };
      }
      return { output: `tool necunoscut: ${tc.name}`, isError: true, durationMs: Date.now() - start };
    } catch (err) {
      return { output: `Error: ${err instanceof Error ? err.message : String(err)}`, isError: true, durationMs: Date.now() - start };
    }
  }


  /** GitHub read-only: căutare repo-uri publice, token opțional din fișier 0600. */
  private async githubSearch(query: string): Promise<string> {
    let token = "";
    if (this.cfg.githubTokenFile) {
      try { token = readFileSync(this.cfg.githubTokenFile, "utf8").trim(); } catch { token = ""; }
    }
    const fetchFn = this.cfg.webFetchFn ?? fetch;
    const r = await fetchFn(
      `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&per_page=5&sort=stars`,
      { signal: AbortSignal.timeout(10_000), headers: {
        accept: "application/vnd.github+json", "user-agent": "HadesCore/0.8",
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      } });
    if (!r.ok) throw new Error(`GitHub HTTP ${r.status}`);
    const data = await r.json() as { items?: Array<{ full_name: string; html_url: string; description?: string; stargazers_count: number; language?: string }> };
    const items = data.items ?? [];
    if (!items.length) return "(niciun repo găsit pe GitHub)";
    return `Repo-uri GitHub pentru „${query}” (citează sursele):\n` + items.map((x, i) =>
      `${i + 1}. ${x.full_name} ★${x.stargazers_count}${x.language ? " · " + x.language : ""}\n   ${x.html_url}\n   ${(x.description ?? "").slice(0, 200)}`).join("\n");
  }

  /**
   * Delegare către pi: proces separat confinat OS (bwrap, vezi
   * delegate-sandbox.ts) — root pin-uit read-only la /work, mediu minim
   * fără HOME/tokenuri moștenite, output combinat plafonat la 64 KiB cu
   * terminare la depășire. Fără bwrap funcțional delegarea e refuzată,
   * niciodată rulată liber. Vizibil în events + stream; rezultatul e
   * raport în buclă, nu scriere.
   */
  private async runDelegate(task: string): Promise<string> {
    if (!this.cfg.piBin) throw new Error("delegate_to_pi neconfigurat (MEOW_PI_BIN lipsește)");
    const clean = task.trim().slice(0, 2000);
    if (!clean) throw new Error("task gol pentru delegate_to_pi");
    const prompt = [
      "Ești pi, muncitor delegat de Hades (core-ul lui Lord). Lucrezi READ-ONLY",
      "în /work (directorul de lucru montat read-only); restul filesystem-ului nu există pentru tine.",
      "Nu scrie, nu edita, nu executa comenzi mutabile. Răspunde scurt, în",
      "română, cu dovezi. Rezultatul tău e un raport pentru Lord, nu o acțiune.",
      "", `Sub-sarcina: ${clean}`,
    ].join("\n");
    // Întărire din review-ul lui pi: --tools read singur păstrează tool-urile
    // MCP și discovery-ul de extensii/context — le închidem explicit.
    // Confinarea OS (bwrap) e stratul care nu depinde de bunăvoința lui pi.
    const piArgs = ["-p", "--no-session", "--tools", "read",
      "--no-mcp", "--no-extensions", "--no-context-files", "--no-approve",
      "--no-skills", "--no-prompt-templates",
      ...(this.cfg.piProvider ? ["--provider", this.cfg.piProvider] : []),
      ...(this.cfg.piModel ? ["--model", this.cfg.piModel] : []),
      "--", prompt];
    this.events.append("delegate:started", { task_len: clean.length, sandbox: "bwrap" }, this.missionId);
    this.publishStream("delegate_started", { task: clean.slice(0, 200) }, this.missionId);
    const result = await (async () => {
      const sandboxRootFd = this.openSandboxDirectory([]);
      try {
        return await runConfinedPi({
          piBin: this.cfg.piBin!,
          piArgs,
          sandboxDirFd: sandboxRootFd,
          timeoutMs: this.cfg.delegateTimeoutMs ?? 300_000,
          bwrapPath: this.cfg.piBwrapPath,
          piNodeDir: this.cfg.piNodeDir,
          authDirRo: this.cfg.piAuthDirRo,
          envAllowlist: this.cfg.piEnvAllowlist,
        });
      } finally {
        closeSync(sandboxRootFd);
      }
    })();
    this.events.append("delegate:finished", {
      code: result.code, duration_ms: result.durationMs,
      output_bytes: result.outputBytes, overflow: result.overflow,
      timed_out: result.timedOut, sandbox: result.sandbox,
      config_files_ro: result.configFilesRo,
    }, this.missionId);
    this.publishStream("delegate_finished",
      { code: result.code, duration_ms: result.durationMs, output: result.stdout.slice(0, 500) },
      this.missionId);
    if (result.overflow) {
      throw new Error(
        `pi oprit: output peste plafonul de ${DELEGATE_OUTPUT_CAP_BYTES / 1024} KiB (stdout+stderr), proces terminat`);
    }
    if (result.timedOut) {
      throw new Error(`pi oprit la timeout (${this.cfg.delegateTimeoutMs ?? 300_000}ms), proces terminat`);
    }
    if (result.code !== 0) {
      throw new Error(`pi a ieșit cu cod ${result.code}: ${(result.stderr || result.stdout).slice(0, 400)}`);
    }
    return `[raport pi, ${Math.round(result.durationMs / 1000)}s, sandbox bwrap]\n${result.stdout.trim()}`;
  }

  private gate: PermissionGate = {
    check: async (tc) => {
      const gated = ["write_file", "file_edit", "delegate_to_pi", "web_search", "web_fetch", "github_search", "create_artifact"];
      if (!gated.includes(tc.name)) {
        return { allowed: false, reason: `tool mutabil nepermis: ${tc.name}` };
      }
      const text = tc.name === "web_search" ? `web_search (interogarea pleacă extern, read-only)\n---\n${String(tc.arguments.query ?? "")}`
        : tc.name === "web_fetch" ? `web_fetch (pagină publică, read-only, SSRF blocat)\n---\n${String(tc.arguments.url ?? "")}`
        : tc.name === "github_search" ? `github_search (read-only)\n---\n${String(tc.arguments.query ?? "")}`
        : tc.name === "create_artifact" ? `create_artifact „${String(tc.arguments.title ?? "")}”\n---\n${String(tc.arguments.text ?? "").slice(0, 1000)}`
        : tc.name === "delegate_to_pi"
        ? `delegate_to_pi (sandbox bwrap read-only /work, mediu minim, output ≤64KiB, --no-mcp/--no-extensions, provider ${this.cfg.piProvider ?? "default"}/${this.cfg.piModel ?? "default"}, config pi ${this.cfg.piAuthDirRo ? `RO doar ${PI_CONFIG_FILES_RO.join("+")}` : "fără credențiale"}, raport în buclă)\n---\n${String(tc.arguments.task ?? "")}`
        : tc.name === "file_edit" ? (() => {
            const proposal = proposeEdit(this.cfg.sandboxDir,
              String(tc.arguments.path ?? ""), String(tc.arguments.old_text ?? ""),
              String(tc.arguments.new_text ?? ""));
            tc.arguments._digest = proposal.digest;
            return `file_edit ${proposal.path} digest:${proposal.digest}\n---\n${proposal.diff}`;
          })()
        : `write_file ${String(tc.arguments.path)}\n---\n${String(tc.arguments.content ?? "")}`;
      const digest = sha256(text);
      // Revizorul orb: doar pentru efecte cu diff/conținut de fișier și
      // doar dacă un revizor e configurat. Vede diff-ul (textul de după
      // separator) + niciun test la momentul gate-ului — declarat ca
      // atare în DTO, nu inventăm rezultate. Timeout/eroare =
      // UNAVAILABLE pe card; aprobarea rămâne a lui Lord, prin gate.
      let blindReview: BlindReviewVerdict | undefined;
      if (this.cfg.blindReviewer
        && (tc.name === "file_edit" || tc.name === "write_file")) {
        const sepAt = text.indexOf("\n---\n");
        blindReview = await runBlindReview(
          buildBlindReviewInput({
            tool: tc.name,
            paths: [String(tc.arguments.path ?? "")],
            diff: sepAt >= 0 ? text.slice(sepAt + 5) : text,
            tests: [],
            effect_digest: digest,
            model: this.cfg.blindReviewModel ?? "blind-reviewer",
          }),
          this.cfg.blindReviewer,
          { timeoutMs: this.cfg.blindReviewTimeoutMs ?? 120_000 },
        );
      }
      const id = randomUUID().slice(0, 8);
      tc.arguments._approval_id = id;
      const opId = resolveOperationId();
      this.claimApproval(opId, id, tc.name, { digest }, this.missionId);
      const approval = await new Promise<boolean>((resolvePromise) => {
        const p: PendingApproval = {
          id, operation_id: opId, mission_id: this.missionId ?? "", tool: tc.name, text, digest,
          created_at: nowIso(),
          expires_at: new Date(Date.now() + this.cfg.approvalTimeoutMs).toISOString(),
          status: "pending", args: tc.arguments,
          mission_text: this.mission ?? undefined,
          ...(blindReview ? { blind_review: blindReview } : {}),
          resolve: resolvePromise, timer: null,
        };
        this.approvals.set(id, p);
        this.armApprovalTimer(p);
        const rec = this.missionId ? this.missions.get(this.missionId) : undefined;
        if (rec) {
          rec.state = "awaiting_approval";
          this.syncMissionOp(rec, "awaiting_approval");
        }
        this.persist();
        this.events.append("approval:created",
          { id, tool: tc.name, text_len: text.length }, this.missionId, id);
        if (blindReview) {
          this.events.append("approval:blind_review",
            { id, state: blindReview.state,
              reasons: blindReview.reasons.length },
            this.missionId, id);
        }
        this.publishStream("approval_created",
          { id, tool: tc.name, summary: approvalHumanSummary(tc.name, text) }, this.missionId);
      });
      return approval
        ? { allowed: true }
        : { allowed: false, reason: "aprobare refuzată sau timeout (timeout = refuz)" };
    },
  };

  decideApproval(id: string, digest: string, decision: "approve" | "reject"):
    { ok: true; status: string; operation_id?: string; replayed?: boolean; exec_state?: string }
    | { ok: false; code: string; http: number } {
    const p = this.approvals.get(id);
    if (!p) {
      // După restart/terminal aproparea poate lipsi din map, dar registrul
      // păstrează decizia: replay-ul aceleiași decizii cu digestul exact e
      // ok fără efect nou; digest greșit / altă decizie = refuz.
      const op = this.operations.get(id);
      if (!op || op.kind !== "approval") {
        return { ok: false, code: "NOT_FOUND", http: 404 };
      }
      if (!op.approval_digest || digest !== op.approval_digest) {
        return { ok: false, code: "DIGEST_MISMATCH", http: 409 };
      }
      if (op.decision === decision) {
        return { ok: true, status: decision === "approve" ? "approved" : "rejected",
          operation_id: op.operation_id, replayed: true, exec_state: op.state };
      }
      return { ok: false, code: "ALREADY_DECIDED", http: 409 };
    }
    if (p.status !== "pending") {
      if (digest !== p.digest) {
        return { ok: false, code: "DIGEST_MISMATCH", http: 409 };
      }
      const recorded = p.operation_id
        ? this.operations.get(p.operation_id)?.decision : undefined;
      if (recorded === decision) {
        return { ok: true, status: p.status, operation_id: p.operation_id,
          replayed: true, exec_state: p.exec_state };
      }
      return { ok: false, code: "ALREADY_DECIDED", http: 409 };
    }
    if (digest !== p.digest) {
      this.events.append("approval:digest_mismatch", { id }, this.missionId, id);
      return { ok: false, code: "DIGEST_MISMATCH", http: 409 };
    }
    // Expirare sincronă: dacă expires_at a trecut între timp (timer-ul încă
    // n-a rulat), aprobarea e refuzată acum, fără niciun efect (timeout = refuz).
    if (Date.parse(p.expires_at) <= Date.now()) {
      if (p.timer) clearTimeout(p.timer);
      p.status = "timeout";
      this.syncApprovalOp(p, "timeout", "aprobare expirată (timeout = refuz)");
      this.events.append("approval:timeout", { id }, p.mission_id, id);
      const rec = this.missions.get(p.mission_id);
      if (rec && rec.state === "awaiting_approval" && p.resolve) rec.state = "running";
      this.persist();
      p.resolve?.(false);
      return { ok: false, code: "APPROVAL_TIMEOUT", http: 409 };
    }
    if (p.timer) clearTimeout(p.timer);
    p.status = decision === "approve" ? "approved" : "rejected";
    if (p.operation_id) {
      this.operations.update(p.operation_id,
        { decision, approval_digest: p.digest });
      this.syncApprovalOp(p, decision === "approve"
        ? "approved_pending_exec" : "rejected");
    }
    if (decision === "approve") p.exec_state = "pending_exec";
    const rec = this.missions.get(p.mission_id);
    if (rec && decision === "approve") rec.state = "approved_pending_exec";
    this.events.append("approval:decided",
      { id, decision, restored: p.resolve === null }, p.mission_id, id);
    // Starea approved_pending_exec e pe disc ÎNAINTE de orice efect.
    this.persist();

    this.publishStream("approval_decided", { id, decision, tool: p.tool }, p.mission_id || null);
    if (p.tool === "device_action") {
      // Core-ul nu execută pe telefon: aprobarea așteaptă poll-ul app-ului.
      p.exec_state = decision === "approve" ? "pending_device" : "executed";
      if (decision === "approve") this.syncApprovalOp(p, "pending_device");
      this.persist();
      if (decision === "approve") {
        this.publishStream("device_action_approved", { id, args: p.args ?? {} }, null);
      }
    } else if (p.tool === "settings_update") {
      if (decision === "approve") {
        p.exec_state = "executing"; this.syncApprovalOp(p, "executing");
        this.persist(); // efectul pornește abia după ce starea e pe disc
        this.applySettings(p.args ?? {});
        this.syncApprovalOp(p, "done");
      }
      p.exec_state = "executed"; this.persist();
    } else if (p.tool === "update_publish") {
      if (decision === "approve") {
        p.exec_state = "executing"; this.syncApprovalOp(p, "executing");
        this.persist();
        const r = this.applyUpdatePublish(p.args ?? {});
        this.syncApprovalOp(p, r.ok ? "done" : "error", r.detail);
      } else this.events.append("update:publish_rejected", { id: p.id }, null, p.id);
      p.exec_state = "executed"; this.persist();
    } else if (p.tool === "memory_proposal" || p.tool === "job_create") {
      void this.executeRestoredApproval(p, decision);
    } else if (p.resolve) {
      if (rec && decision === "reject") rec.state = "running";
      this.persist();
      p.resolve(decision === "approve");
    } else if (decision === "approve") {
      // Aprobare restaurată: bucla originală a murit, executăm + reluăm bucla.
      void this.executeRestoredApproval(p, decision);
    } else {
      if (rec) rec.state = "done";
      if (this.missionState !== "running") {
        this.lastResult = {
          text: "Aprobare restaurată după restart, refuzată de Lord. Nimic executat.",
          stopReason: "approval_rejected", totalTokens: 0, finished_at: nowIso(),
        };
        this.missionState = "done";
      }
      this.persist();
      this.drainQueue();
    }
    return { ok: true, status: p.status, operation_id: p.operation_id };
  }

  /**
   * Execuția unei aprobări fără buclă vie (restaurată / memory_proposal /
   * approved_pending_exec la boot). Idempotentă: write_file același conținut,
   * memory_proposal deja aplicată = ok fără dublare. După execuție, misiunea
   * originală continuă printr-o misiune de continuare până la final_answer,
   * fără să ceară din nou aceeași scriere. Nu minte missionState dacă altă
   * misiune rulează.
   */
  private async executeRestoredApproval(
    p: PendingApproval, decision: "approve" | "reject" = "approve",
  ): Promise<void> {
    // No-replay: o aprobare deja executată/anulată/incertă nu se re-execută.
    if (p.exec_state === "executed" || p.exec_state === "acked"
        || p.exec_state === "cancelled" || p.exec_state === "uncertain") return;
    const rec = this.missions.get(p.mission_id);
    if (decision === "reject" || p.status === "rejected") {
      if (p.tool === "job_create") {
        this.events.append("job:create_rejected", {}, null, p.id);
      }
      if (p.tool === "update_publish") {
        this.events.append("update:publish_rejected", { id: p.id }, null, p.id);
      }
      if (p.tool === "memory_proposal") {
        this.memory.rejectProposal(String(p.args?.proposal_id ?? ""));
        this.events.append("memory:proposal_rejected",
          { proposal_id: String(p.args?.proposal_id ?? "") }, p.mission_id, p.id);
      }
      p.exec_state = "executed";
      this.syncApprovalOp(p, "rejected");
      if (rec && rec.state === "approved_pending_exec") rec.state = "done";
      if (this.missionState !== "running") {
        this.lastResult = {
          text: "Propunere de memorie refuzată de Lord. Nimic scris.",
          stopReason: "memory_proposal_rejected", totalTokens: 0, finished_at: nowIso(),
        };
        this.missionState = "done";
      }
      this.persist();
      this.drainQueue();
      return;
    }

    // Starea `executing` e pe disc ÎNAINTE de efect: un crash de aici încolo
    // e livrare incertă, nu motiv de re-execuție oarbă la boot (vezi
    // loadState: doar efectele dovedit idempotente se reiau).
    p.exec_state = "executing";
    this.syncApprovalOp(p, "executing");
    this.persist();
    let output: string;
    let isError = false;
    const journaledDispatch = async (
      effect: () => Promise<{ output: string; isError: boolean }>,
    ): Promise<{ output: string; isError: boolean }> => {
      const argsHash = sha256(JSON.stringify({ tool: p.tool, args: p.args ?? {}, digest: p.digest }));
      try {
        const r = await this.effectJournal.executeOnce(
          { approvalId: p.id, tool: p.tool, argsHash },
          async () => {
            const inner = await effect();
            if (inner.isError) throw new Error(inner.output);
            return inner.output;
          });
        if (r.state === "uncertain") {
          return { output: `Efect incert pentru aprobarea ${p.id}: nu s-a re-executat.`, isError: true };
        }
        return { output: r.result ?? "", isError: false };
      } catch (err) {
        return { output: String(err instanceof Error ? err.message : err), isError: true };
      }
    };
    if (p.tool === "update_publish") {
      const r = await journaledDispatch(async () => {
        const inner = this.applyUpdatePublish(p.args ?? {});
        return { output: inner.detail, isError: !inner.ok };
      });
      output = r.output; isError = r.isError;
    } else if (p.tool === "job_create") {
      // ID determinist din aprobare: reluarea după crash nu dublează jobul.
      const r = await journaledDispatch(async () => {
        const job = this.features.addJob(String(p.args?.title ?? "Job"),
          String(p.args?.mission_text ?? ""), Number(p.args?.interval_minutes ?? 60),
          `job-${p.id}`);
        this.events.append("job:created", { job_id: job.id }, null, p.id);
        this.generateFeed();
        return { output: `job ${job.id} activ, la ${job.interval_minutes} min, următorul ${job.next_run_at}`, isError: false };
      });
      output = r.output; isError = r.isError;
    } else if (p.tool === "memory_proposal") {
      const proposalId = String(p.args?.proposal_id ?? "");
      const r = await journaledDispatch(async () => {
        const applied = this.memory.applyProposal(proposalId);
        this.events.append("memory:proposal_applied",
          { proposal_id: proposalId, ok: applied.ok }, p.mission_id, p.id);
        return { output: applied.detail, isError: !applied.ok };
      });
      output = r.output; isError = r.isError;
    } else {
      const r = await this.executeTool({ id: p.id, name: p.tool,
        arguments: { ...(p.args ?? {}), _approval_id: p.id } });
      output = r.output;
      isError = r.isError;
      this.events.append("approval:executed_after_restart",
        { id: p.id, output_len: r.output.length, isError: r.isError }, p.mission_id, p.id);
    }
    p.exec_state = "executed";
    this.syncApprovalOp(p, isError ? "error" : "done", output);
    if (rec) {
      rec.state = isError ? "error" : "done";
      this.syncMissionOp(rec, isError ? "error" : "done");
    }

    // Reluare buclă: continuare cu misiunea originală + rezultatul tool-ului.
    const original = p.mission_text ?? rec?.text;
    if (p.tool !== "memory_proposal" && p.tool !== "job_create" && p.tool !== "update_publish" && original && !isError) {
      const contId = `cont-${p.id}`;
      if (this.missions.has(contId)) {
        this.persist(); this.drainQueue(); return;
      }
      const cont: MissionRecord = {
        id: contId, operation_id: resolveOperationId(),
        text: [
          `${CONTINUATION_MARKER} Continuă misiunea originală după aprobarea executată.`,
          `Misiune originală: ${original}`,
          `Rezultat tool (${p.tool}): ${output}`,
          "Scrierea e deja executată: nu o cere din nou. Dă răspunsul final cu dovada.",
        ].join("\n"),
        state: "queued", queued_at: nowIso(), continuation_of: p.mission_id,
      };
      this.missions.set(cont.id, cont);
      this.operations.claim({
        operation_id: cont.operation_id!, kind: "mission", ref_id: cont.id,
        payload_hash: payloadHash({ continuation_of: p.mission_id, approval: p.id }),
        state: "queued", mission_id: cont.id,
      });
      this.events.append("mission:continuation_queued", { of: p.mission_id }, cont.id, p.id);
    } else if (this.missionState !== "running") {
      this.missionId = p.mission_id || this.missionId;
      this.missionState = isError ? "error" : "done";
      this.loopState = TurnState.DONE;
      this.lastResult = {
        text: p.tool === "memory_proposal"
          ? (isError
            ? `Propunere de memorie aprobată dar neaplicată: ${output}`
            : `Propunere de memorie aprobată și aplicată: ${output}`)
          : (isError
            ? `Eroare la executarea după restart: ${output}`
            : `Aprobat după restart și executat: ${output}`),
        stopReason: isError ? "fatal_error" : "approval_restored",
        totalTokens: 0, finished_at: nowIso(),
      };
    }
    this.persist();
    this.drainQueue();
  }

  pendingApprovals(): Approval[] {
    return [...this.approvals.values()]
      .filter((a) => a.status === "pending")
      .map(({ resolve: _r, timer: _t, ...rest }) => rest);
  }

  /** Rezumat pentru statusul AUTENTIFICAT (/status): fără digest, fără text complet.
   *  NU e public: summary-ul poate conține nume de fișiere/destinatari. */
  approvalsSummary(): Array<{ id: string; tool: string; summary: string; expires_at: string; blind_review_state: string | null }> {
    return this.pendingApprovals().map((a) => ({
      id: a.id,
      tool: a.tool,
      blind_review_state: a.blind_review?.state ?? null,
      // Prima linie: „write_file nota.txt” / „memory_proposal new” — fără conținut.
      summary: approvalHumanSummary(a.tool, a.text),
      expires_at: a.expires_at,
    }));
  }

  /** Detaliul complet (digest + text), doar după autentificare. */
  approvalDetail(id: string): Approval | null {
    const p = this.approvals.get(id);
    if (!p || p.status !== "pending") return null;
    const { resolve: _r, timer: _t, ...rest } = p;
    return rest;
  }

  /** Evenimente sanitizate pentru /events: type/mission_id/lungimi, fără conținut. */
  eventsSanitized(n = 50) {
    return {
      verify: this.events.verify(this.eventsCheckpoint),
      events: this.events.tail(n).map((e) => ({
        seq: e.seq, ts: e.ts, type: e.type, mission_id: e.mission_id,
        payload: sanitizePayload(e.payload),
      })),
    };
  }

  // ─── Memorie: RMF + Simi/1-one adaptat, proposal-first ───
  memoryCount(): number {
    return this.memory.all().filter((r) => !r.superseded_by).length;
  }

  proposeMemory(input: {
    text: string; type?: MemoryType; tier?: MemoryTier;
    confidence?: number; source?: string; anchored?: boolean;
    scope?: string; operation_id?: string;
  }): { proposal: MemoryProposal; approval: Approval } {
    // Scope validat ÎNAINTE de claimApproval: zero chei orfane pe input invalid.
    const scope = input.scope ?? "global";
    if (!isValidMemoryScope(scope)) throw new Error(`scope invalid: ${scope}`);
    const opId = resolveOperationId(input.operation_id);
    const refId = randomUUID().slice(0, 8);
    // Amprenta pe hash-ul textului, nu pe text: secretul nu lasă urme noi.
    // Confidence normalizat la default-ul real din memory.propose (0.8):
    // retry cu 0.8 explicit == retry cu câmpul omis (aceeași operație).
    const dup = this.claimApproval(opId, refId, "memory_proposal",
      { text_hash: sha256(input.text), type: input.type ?? "fact",
        tier: input.tier ?? "internal", confidence: input.confidence ?? 0.8,
        source: input.source ?? null, anchored: input.anchored ?? false,
        scope },
      this.missionId);
    if (dup) {
      const proposalId = this.operations.get(opId)?.proposal_id ?? "";
      const proposal = this.memory.proposals().find((x) => x.id === proposalId);
      if (proposal) return { proposal, approval: dup };
      this.operations.release(opId); // propunere dispărută: acceptare nouă
    }
    const proposal = this.memory.propose({ ...input, scope });
    this.operations.update(opId, { proposal_id: proposal.id });
    const text = [
      `memory_proposal ${proposal.kind}`,
      // Secret: nici approval text nu conține conținutul, doar hash-ul propunerii.
      `text: ${proposal.tier === "secret"
        ? `[secret — conținutul nu se stochează; hash ${proposal.text_hash?.slice(0, 16) ?? "?"}…]`
        : proposal.text}`,
      `tip: ${proposal.type} · tier: ${proposal.tier} · încredere: ${proposal.confidence}`,
      `scope: ${scope}`,
      proposal.target_id ? `țintă: ${proposal.target_id} (base-version ${proposal.base_version})` : "țintă: —",
      `motiv: ${proposal.reason}`,
      `câștigător propus: ${proposal.proposed_winner}`,
    ].join("\n");
    const digest = sha256(text);
    const id = refId;
    const p: PendingApproval = {
      id, operation_id: opId, mission_id: this.missionId ?? "", tool: "memory_proposal", text, digest,
      created_at: nowIso(),
      expires_at: new Date(Date.now() + Math.max(this.cfg.approvalTimeoutMs, 24 * 3600_000)).toISOString(),
      status: "pending", args: { proposal_id: proposal.id }, resolve: null, timer: null,
    };
    this.approvals.set(id, p);
    this.armApprovalTimer(p);
    this.memory.attachApproval(proposal.id, id);
    this.persist();
    this.publishStream("approval_created",
      { id, tool: "memory_proposal", summary: approvalHumanSummary("memory_proposal", text) }, this.missionId);
    this.events.append("memory:proposal_created",
      { proposal_id: proposal.id, approval_id: id, kind: proposal.kind, scope },
      this.missionId, id);
    const { resolve: _r, timer: _t, ...approval } = p;
    return { proposal, approval };
  }

  /**
   * Fix 1 (audit Gimi, critic): episodul de misiune NU mai intră direct în
   * vault. Înainte, misiunea + rezultatul + fragmente de tool output erau
   * scrise prin memory.addEpisode ca episodic/internal, deci un canar din
   * tool output ajungea în recall (inclusiv caller cloud) fără aprobare —
   * proposal-first era ocolit.
   *
   * Decizia: istoricul operațional trăiește separat, în
   * <dataDir>/operational-history.jsonl (0600, rotație o generație la
   * eventsMaxBytes), cu clasificare explicită "operational/confidential".
   * NU e în vault (dataDir/memory), NU e indexat FTS și NU intră în recall
   * pentru niciun caller. Singura cale spre memoria oficială rămâne
   * extragerea euristică de fapte din textul misiunii (afirmații ale
   * utilizatorului), propusă prin proposeMemory/gate mai jos. Nu propunem
   * episodul întreg: ar reexpune tool output-ul brut în textul de aprobare.
   * Returnează calea istoricului operațional (apelantul o ignoră azi).
   */
  private operationalHistoryPath(): string {
    return join(this.cfg.dataDir, "operational-history.jsonl");
  }

  private recordMissionHistory(mission: string, result: LoopResult): string {
    const isMock = this.modelMode === "mock";
    const path = this.operationalHistoryPath();
    const maxBytes = this.cfg.eventsMaxBytes ?? 10 * 1024 * 1024;
    try {
      if (existsSync(path) && statSync(path).size >= maxBytes) {
        renameSync(path, path + ".1"); // o generație, ca events.jsonl
      }
    } catch { /* rotația eșuată nu blochează append-ul */ }
    const entry = {
      ts: nowIso(),
      classification: "operational/confidential",
      in_vault: false,
      in_recall: false,
      mission_id: this.missionId,
      mock: isMock,
      source: `meow-core mission ${this.missionId}${isMock ? " (mock)" : ""}`,
      mission,
      result: result.text || "(fără text final)",
      stop_reason: result.stopReason,
      tools: result.toolResults.map((t) => ({
        tool: t.toolName,
        status: t.isError ? "EROARE" : "ok",
        output: t.output.slice(0, 2000),
      })),
    };
    if (!existsSync(path)) writeFileSync(path, "", { mode: 0o600 });
    appendFileSync(path, JSON.stringify(entry) + "\n");
    try { chmodSync(path, 0o600); } catch { /* fs fără moduri */ }
    this.events.append("history:operational_recorded",
      { classification: entry.classification, mock: isMock }, this.missionId);
    // Doar fapte din textul misiunii, prin gate; niciodată din rezultat/tool output.
    for (const draft of extractHeuristic(mission)) {
      if (isNoise(draft.text)) continue;
      // Euristica e globală: compară doar propuneri din scope-ul "global".
      const pendingSame = this.memory.proposals().some(
        (x) => x.scope === "global" && x.status === "pending" && x.text === draft.text);
      if (pendingSame) continue;
      const { proposal } = this.proposeMemory({
        text: draft.text, type: draft.type, anchored: draft.anchored,
        scope: "global",
        confidence: draft.anchored ? 0.95 : 0.8,
        source: `euristică RO din misiunea ${this.missionId}`,
      });
      this.events.append("memory:heuristic_candidate",
        { proposal_id: proposal.id, kind: proposal.kind }, this.missionId);
    }
    return path;
  }

  private retriever: MemoryRetriever = {
    retrieve: async (query) => {
      // Core-ul local: caller derivat din contextul local, nu din query param.
      let hits = this.memory.recall(query, "local", 5, Date.now(), { scope: "global" });
      // Cloud: doar internal pleacă; confidential/secret rămân local (M2).
      if (this.missionProviderChain?.[0]?.kind === "cloud")
        hits = hits.filter((h) => h.tier === "internal");
      if (!hits.length) return null;
      let total = 0;
      const parts: string[] = [];
      for (const h of hits) {
        const chunk = `[memorie ${h.type}${h.pinned ? " pinned" : ""}: ${h.id} · sursă: ${h.source} · scor ${h.score}]\n${h.text.slice(0, 4000)}`;
        if (total + chunk.length > 16_000) break;
        parts.push(chunk);
        total += chunk.length;
      }
      return parts.join("\n\n") || null;
    },
  };

  // ─── Model: OpenAI-compatible real sau mock determinist etichetat ───
  private estimateUsage(messages: Message[], text: string) {
    const prompt = Math.ceil(messages.reduce((s, m) => s + (m.content?.length ?? 0), 0) / CHARS_PER_TOKEN);
    const completion = Math.max(1, Math.ceil(text.length / CHARS_PER_TOKEN));
    return { promptTokens: prompt, completionTokens: completion, totalTokens: prompt + completion };
  }

  private mockCall: CallModel = async (messages, options) => {
    const system = messages.find((m) => m.role === "system")?.content ?? "";
    const userMsgs = messages.filter((m) => m.role === "user");
    const mission = userMsgs.at(-1)?.content ?? "";
    const toolMsgs = messages.filter((m) => m.role === "tool");
    const reply = (text: string, toolCalls: ToolCall[] = []) => ({
      text, toolCalls, finishReason: toolCalls.length ? "tool_calls" : "stop",
      usage: this.estimateUsage(messages, text + JSON.stringify(toolCalls)),
    });
    const final = async (answer: string) => {
      // Streaming progresiv și în mock: răspunsul curge în bucăți, ca la modelul real.
      const full = JSON.stringify({ answer });
      options.callbacks.onToolCallBegin("mock_final", "final_answer");
      for (let i = 0; i < full.length; i += 24) {
        options.callbacks.onToolCallDelta("mock_final", full.slice(i, i + 24));
        await new Promise((r) => setTimeout(r, 12));
      }
      return reply("", [{ id: `mock_${Date.now()}`, name: "final_answer", arguments: { answer } }]);
    };

    if (mission.startsWith(CONTINUATION_MARKER)) {
      const resultLine = mission.split("\n").find((l) => l.startsWith("Rezultat tool")) ?? "";
      return final(`[mock] Continuare după aprobare executată: ${resultLine.replace("Rezultat tool", "rezultat").slice(0, 300)}`);
    }
    if (toolMsgs.length) {
      const last = toolMsgs.at(-1)?.content ?? "";
      return final(`[mock] Rezultat tool: ${last.slice(0, 500)}`);
    }
    if (/aminte|amint|ce ai făcut|ce ai facut|recall/i.test(mission) && system.includes("<relevant_context>")) {
      const ctx = system.split("<relevant_context>")[1]?.split("</relevant_context>")[0]?.trim() ?? "";
      return final(`[mock] Din memoria episodică: ${ctx.slice(0, 600)}`);
    }

    const webSearchMatch = mission.match(/caut[ăa](?:\s+pe)?\s+web\s*[:：]\s*(.+)/is);
    if (webSearchMatch) return reply("[mock] caut pe web prin poartă", [{ id: `mock_${Date.now()}`, name: "web_search", arguments: { query: webSearchMatch[1]!.trim() } }]);
    const ghMatch = mission.match(/caut[ăa](?:\s+pe)?\s+github\s*[:：]\s*(.+)/is);
    if (ghMatch) return reply("[mock] caut pe GitHub prin poartă", [{ id: `mock_${Date.now()}`, name: "github_search", arguments: { query: ghMatch[1]!.trim() } }]);
    const fetchMatch = mission.match(/(?:deschide|citește pagina|citeste pagina)\s+(https?:\/\/\S+)/i);
    if (fetchMatch) return reply("[mock] citesc pagina prin poartă", [{ id: `mock_${Date.now()}`, name: "web_fetch", arguments: { url: fetchMatch[1] } }]);
    const artMatch = mission.match(/f[ăa] un artefact\s*[:：]\s*([^|]+)\|\s*(.+)/is);
    if (artMatch) return reply("[mock] creez artefact prin poartă", [{ id: `mock_${Date.now()}`, name: "create_artifact", arguments: { title: artMatch[1]!.trim(), text: artMatch[2]!.trim(), kind: "card" } }]);
    const delegateMatch = mission.match(/deleag[ăa](?:-i)? lui pi\s*[:：]\s*(.+)/is);
    if (delegateMatch) {
      return reply("[mock] deleg lui pi prin poartă", [
        { id: `mock_${Date.now()}`, name: "delegate_to_pi",
          arguments: { task: delegateMatch[1]!.trim() } },
      ]);
    }
    const fileMatch = mission.match(/([\w./-]+\.(?:txt|md|json|log))/i);
    if (/scrie|write|creează|creeaza|create|salvează|salveaza/i.test(mission)) {
      const path = fileMatch?.[1] ?? "nota.txt";
      const afterColon = mission.split(/[:：]/).slice(1).join(":").trim();
      const quoted = mission.match(/[„"']([^„"']+)[”"']/)?.[1];
      const content = quoted || afterColon || mission;
      return reply("[mock] cer scriere prin poartă", [
        { id: `mock_${Date.now()}`, name: "write_file", arguments: { path, content } },
      ]);
    }
    if (/citește|citeste|read|deschide/i.test(mission) && fileMatch) {
      return reply("[mock] citesc", [
        { id: `mock_${Date.now()}`, name: "read_file", arguments: { path: fileMatch[1] } },
      ]);
    }
    if (/listează|listeaza|list|fișiere|fisiere|ce ai în sandbox/i.test(mission)) {
      return reply("[mock] listez", [
        { id: `mock_${Date.now()}`, name: "list_files", arguments: {} },
      ]);
    }
    return final(`[mock] Am primit misiunea: „${mission.slice(0, 200)}”. Modelul local nu răspunde; spune-mi „listează fișierele”, „citește X.txt” sau „scrie în X.txt: text”.`);
  };

  private realCall: CallModel = async (messages, options) => {
    const oaiMessages = messages.map((m) => {
      if (m.role === "tool") return { role: "tool", tool_call_id: m.tool_call_id, content: m.content ?? "" };
      if (m.tool_calls?.length) {
        return {
          role: "assistant", content: m.content ?? "",
          tool_calls: m.tool_calls.map((tc) => ({
            id: tc.id, type: "function",
            function: { name: tc.name, arguments: JSON.stringify(tc.arguments) },
          })),
        };
      }
      return { role: m.role, content: m.content ?? "" };
    });
    const tools = options.tools.map((t) => ({
      type: "function",
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
    const r = await fetch(`${this.cfg.modelBaseUrl}/chat/completions`, {
      method: "POST",
      signal: AbortSignal.timeout(120_000),
      headers: {
        "content-type": "application/json",
        ...(this.cfg.modelApiKey ? { authorization: `Bearer ${this.cfg.modelApiKey}` } : {}),
      },
      body: JSON.stringify({
        model: this.cfg.model, messages: oaiMessages, tools,
        tool_choice: "auto", max_tokens: options.maxTokens, temperature: 0.3,
        stream: true, stream_options: { include_usage: true },
      }),
    });
    if (!r.ok) throw new Error(`model HTTP ${r.status}: ${(await r.text()).slice(0, 300)}`);
    const ctype = r.headers.get("content-type") ?? "";
    if (!ctype.includes("text/event-stream") || !r.body) {
      // Server fără streaming: parsăm JSON-ul întreg (fallback cinstit).
      const data = (await r.json()) as {
        choices?: Array<{ message?: { content?: string; tool_calls?: Array<{ id: string; function: { name: string; arguments: string } }> }; finish_reason?: string }>;
        usage?: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number };
      };
      const choice = data.choices?.[0];
      const toolCalls: ToolCall[] = (choice?.message?.tool_calls ?? []).map((tc) => {
        let args: Record<string, unknown> = {};
        try { args = JSON.parse(tc.function.arguments) as Record<string, unknown>; } catch { args = {}; }
        return { id: tc.id, name: tc.function.name, arguments: args };
      });
      const text = choice?.message?.content ?? "";
      if (text) options.callbacks.onToken(text);
      const usage = data.usage
        ? { promptTokens: data.usage.prompt_tokens ?? 0,
            completionTokens: data.usage.completion_tokens ?? 0,
            totalTokens: data.usage.total_tokens ?? 0 }
        : this.estimateUsage(messages, text);
      return { text, toolCalls, finishReason: choice?.finish_reason ?? "stop", usage,
        rawUsage: { input_tokens: usage.promptTokens, output_tokens: usage.completionTokens } };
    }
    // Streaming SSE real: tokenii și argumentele tool-urilor curg progresiv.
    let text = "";
    let finishReason = "stop";
    let usageRaw: { prompt_tokens?: number; completion_tokens?: number; total_tokens?: number } | undefined;
    const calls = new Map<number, { id: string; name: string; args: string; begun: boolean }>();
    const reader = r.body.getReader();
    const decoder = new TextDecoder();
    let buf = "";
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
        if (payload === "[DONE]") continue;
        let chunk: {
          choices?: Array<{ delta?: { content?: string; tool_calls?: Array<{
            index?: number; id?: string;
            function?: { name?: string; arguments?: string };
          }> }; finish_reason?: string }>;
          usage?: typeof usageRaw;
        };
        try { chunk = JSON.parse(payload); } catch { continue; }
        if (chunk.usage) usageRaw = chunk.usage;
        const choice = chunk.choices?.[0];
        if (!choice) continue;
        if (choice.finish_reason) finishReason = choice.finish_reason;
        const delta = choice.delta?.content ?? "";
        if (delta) { text += delta; options.callbacks.onToken(delta); }
        for (const tc of choice.delta?.tool_calls ?? []) {
          const idx = tc.index ?? 0;
          let cur = calls.get(idx);
          if (!cur) { cur = { id: tc.id ?? `call_${idx}`, name: "", args: "", begun: false }; calls.set(idx, cur); }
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
    const toolCalls: ToolCall[] = [...calls.values()].filter((c) => c.name).map((c) => {
      let args: Record<string, unknown> = {};
      try { args = JSON.parse(c.args || "{}") as Record<string, unknown>; } catch { args = {}; }
      return { id: c.id, name: c.name, arguments: args };
    });
    const usage = usageRaw
      ? { promptTokens: usageRaw.prompt_tokens ?? 0,
          completionTokens: usageRaw.completion_tokens ?? 0,
          totalTokens: usageRaw.total_tokens ?? 0 }
      : this.estimateUsage(messages, text + JSON.stringify(toolCalls));
    return { text, toolCalls, finishReason, usage,
      rawUsage: { input_tokens: usage.promptTokens, output_tokens: usage.completionTokens } };
  };

  private callModel: CallModel = async (messages, options) => {
    const chain = this.missionProviderChain;
    if (chain && chain.length) {
      const call = makeFallbackCallModel(chain, this.cfg.providerFetchFn, {
        budgets: this.providerBudgets,
        onFallback: (e) => this.events.append("provider:fallback",
          { from: e.from, to: e.to, reason: e.reason }, this.missionId),
      });
      const result = await call(messages, options);
      this.persist();
      return result;
    }
    if (this.modelMode === "local") {
      try {
        return await this.realCall(messages, options);
      } catch (err) {
        this.modelMode = "mock";
        this.events.append("core:model_fallback_mock",
          { error: String(err).slice(0, 300) }, this.missionId);
        this.startReprobe();
      }
    }
    return this.mockCall(messages, options);
  };

  // ─── Misiune prin buclă ───
  async runMission(text: string, opts: { conversation_id?: string | null;
      goal_id?: string | null; operation_id?: string } = {}):
    Promise<{ mission_id: string; queued: boolean; position: number;
      conversation_id: string | null; operation_id: string;
      replayed?: boolean; state?: string }> {
    this.rollBudgetIfNewDay();
    const conv = this.features.conversation(opts.conversation_id);
    const opId = resolveOperationId(opts.operation_id);
    const refId = randomUUID().slice(0, 8);
    const { op, created } = this.operations.claim({
      operation_id: opId, kind: "mission", ref_id: refId,
      payload_hash: payloadHash({ text,
        conversation_id: opts.conversation_id ?? null,
        goal_id: opts.goal_id ?? null }),
      state: "queued", mission_id: refId,
    });
    if (!created) {
      // Retry după livrare incertă: aceeași misiune, niciun efect nou.
      const existing = this.missions.get(op.ref_id);
      return { mission_id: op.ref_id,
        queued: op.state === "queued" || op.state === "running"
          || op.state === "awaiting_approval",
        position: 0, conversation_id: existing?.conversation_id ?? null,
        operation_id: opId, replayed: true, state: op.state };
    }
    const rec: MissionRecord = {
      id: refId, operation_id: opId, text, state: "queued", queued_at: nowIso(),
      conversation_id: conv?.id ?? null,
      goal_id: this.features.goal(opts.goal_id)?.id ?? null,
    };
    if (!text.startsWith(CONTINUATION_MARKER)) {
      this.features.appendMessage(rec.conversation_id, "lord", text, rec.id);
    }
    this.missions.set(rec.id, rec);
    this.persist(); // queued pe disc înainte de orice efect
    const queued = [...this.missions.values()].filter((m) => m.state === "queued");
    const position = queued.findIndex((m) => m.id === rec.id);
    if (this.missionState === "running" || position > 0) {
      this.events.append("mission:queued", { text_len: text.length, position: position + 1 }, rec.id);
      return { mission_id: rec.id, queued: true, position: position + 1,
        conversation_id: rec.conversation_id ?? null, operation_id: opId };
    }
    this.drainQueue();
    return { mission_id: rec.id, queued: false, position: 0,
      conversation_id: rec.conversation_id ?? null, operation_id: opId };
  }

  private async startMission(rec: MissionRecord): Promise<void> {
    const missionId = rec.id;
    const text = rec.text;
    this.missionId = missionId;
    this.mission = text;
    this.missionState = "running";
    this.loopState = TurnState.RESTORE;
    this.events.append("mission:start", { text_len: text.length, resumed: !!rec.resumed }, missionId);
    this.persist();

    const subs = new Set<(e: LoopEvent) => void>();
    let finalArgs = "";
    let finalToolId = "";
    this.publishStream("mission_start", { text }, missionId);
    // Rutare deterministă de intenție (reparație 2026-12-20): aplicație pe
    // telefon ≠ site web. Interceptăm ÎNAINTE de model/web — fraza exactă
    // „întra pe aplicația deepseek” nu mai ajunge niciodată la web_fetch.
    // Multi-provider: prefix [cloud:id]/[local] sau implicit local.
    // Tier: dacă recall-ul relevant conține confidential, cloud e refuzat.
    let missionText = text;
    try {
      const hits = this.memory.recall(text, "local", 5, Date.now(), { scope: "global" });
      const tier = hits.some((h) => h.tier === "confidential") ? "confidential" as const : "internal" as const;
      const sel = selectProvider(text, this.providers, { tier, budgets: this.providerBudgets });
      missionText = sel.cleanedText;
      // Lanțul se folosește doar dacă providerul ales e cloud sau config explicit;
      // local implicit rămâne pe calea realCall/mock existentă (probe + reprobe).
      this.missionProviderChain = sel.provider.kind === "cloud" ? sel.chain : null;
      this.activeProviderId = sel.provider.id;
      if (sel.explicit || sel.cloudRefused)
        this.events.append("provider:selected",
          { provider: sel.provider.id, kind: sel.provider.kind, explicit: sel.explicit,
            cloud_refused: sel.cloudRefused, reason: sel.reason }, missionId);
      if (sel.cloudRefused) {
        // Răspunsul continuă local, dar Lord află de ce nu a plecat la cloud.
        this.publishStream("provider_cloud_refused", { reason: sel.reason }, missionId);
      }
    } catch (err) {
      this.missionProviderChain = null;
      const errMsg = err instanceof Error ? err.message : String(err);
      this.events.append("provider:selection_error",
        { error: errMsg.slice(0, 200) }, missionId);
      // Fail-closed: selectProvider eșuat nu cade tăcut pe mock/local.
      // Misiunea se oprește vizibil, zero apel model; coada merge mai departe.
      this.activeProviderId = null;
      rec.state = "error";
      this.syncMissionOp(rec, "error", errMsg.slice(0, 200));
      this.missionState = "error";
      this.loopState = TurnState.DONE;
      const msg = `Misiune oprită: selecția providerului a eșuat (${errMsg.slice(0, 200)})`;
      this.lastResult = { text: msg, stopReason: "provider_selection_error",
        totalTokens: 0, finished_at: nowIso() };
      this.features.appendMessage(rec.conversation_id, "hades", msg, missionId);
      this.events.append("mission:error",
        { error: msg.slice(0, 300), stopReason: "provider_selection_error" }, missionId);
      this.publishStream("mission_error",
        { error: msg.slice(0, 500), stop_reason: "provider_selection_error" }, missionId);
      this.persist();
      this.drainQueue();
      return;
    }
    const intent = classifyIntent(missionText);
    if (intent.kind === "app" || intent.kind === "ambiguous") {
      const appName = intent.appName ?? "";
      let answer: string;
      if (intent.kind === "ambiguous") {
        answer = `Te referi la aplicația ${appName} de pe telefon sau la site-ul ${appName}? `
          + "Spune „aplicația” sau „site-ul” și execut exact aia — nu ghicesc.";
      } else {
        const targetDev = this.devices.list().find((d) =>
          d.id === this.lastScreen?.device_id && !d.revoked)
          ?? this.devices.list().find((d) => !d.revoked && d.scope === "local"
               && d.perms.includes("hands.execute"));
        const target = targetDev?.id;
        // Rezolvare din inventarul REAL al device-ului (etichetă, nu doar
        // nume de pachet: „Muse” = com.facebook.aura pe S20, verificat
        // 2026-12-20). Harta statică e doar fallback fără inventar.
        const inv = target ? this.appInventories.get(target) : undefined;
        const fromInv = inv ? resolveFromInventory(appName, inv.apps) : undefined;
        const pkg = fromInv?.package_name
          ?? (!inv ? intent.packageName : undefined);
        const phoneName = inv?.device_name ?? targetDev?.name ?? "telefon";
        if (!target) {
          answer = `Am înțeles: aplicația ${appName} pe telefon, nu site-ul. `
            + "Dar n-am niciun telefon împerecheat cu mâini active acum — fă pairing + activează mâinile în app, apoi cere din nou.";
        } else if (!pkg) {
          answer = inv
            ? `„${appName}” nu e instalată pe ${phoneName} — am verificat inventarul real al telefonului (${inv.apps.length} aplicații). `
              + "Pot deschide Play Store prin poartă dacă vrei s-o instalezi: spune „deschide play store”."
            : `Am înțeles: aplicația „${appName}” pe telefon, nu site-ul. `
              + "Dar telefonul nu mi-a trimis încă inventarul de aplicații, deci nu știu sigur dacă e instalată. "
              + "Deschide o dată app-ul Hades pe telefon (trimite inventarul la pornire), apoi cere din nou.";
        } else {
          const approval = this.proposeDeviceAction({
            action: "open_app", label: fromInv?.label ?? appName, device_id: target,
            recipient: fromInv?.label ?? appName, payload_text: pkg,
            effect: `deschide aplicația „${fromInv?.label ?? appName}” pe telefon`,
            reason: `intenție deterministă din misiune: „${text.slice(0, 120)}” — aplicație, nu site`,
            package_name: pkg,
          });
          answer = `Am înțeles: aplicația ${fromInv?.label ?? appName} pe telefon, nu site-ul. `
            + `Am propus deschiderea prin poartă (aprobare ${approval.id}, pachet ${pkg}) — `
            + "aprob-o o dată în app/notificare și se deschide, cu revalidare la execuție.";
        }
      }
      this.events.append("intent:routed",
        { kind: intent.kind, app: appName, package: intent.packageName ?? null,
          reason: intent.reason, web_called: false }, missionId);
      this.lastResult = { text: answer, stopReason: "intent_routed",
        totalTokens: 0, finished_at: nowIso() };
      rec.state = "done";
      this.syncMissionOp(rec, "done", "intent_routed");
      this.features.appendMessage(rec.conversation_id, "hades", answer, missionId);
      this.missionState = "done";
      this.loopState = TurnState.DONE;
      this.recordMissionHistory(text, { text: answer, stopReason: "intent_routed",
        totalTokens: 0, trace: [], toolResults: [] } as unknown as LoopResult);
      this.publishStream("answer_final", { text: answer }, missionId);
      this.publishStream("mission_end", { text: answer, stop_reason: "intent_routed" }, missionId);
      this.events.append("mission:end",
        { stopReason: "intent_routed", totalTokens: 0, text_len: answer.length,
          trace: ["INTENT(" + intent.kind + ")"] }, missionId);
      this.persist();
      this.drainQueue();
      return;
    }
    const bus = {
      emit: (e: LoopEvent) => {
        if (e.type === "turn:state_transition") this.loopState = e.to;
        if (e.type === "provider:after_call") this.tokens.model_calls += 1;
        if (e.type === "compaction:applied") this.compactions += 1;
        if (e.type === "tool:before_execute") {
          // `executing` pe disc înainte de efect (crash = incert, nu replay).
          for (const p of this.approvals.values()) {
            if (p.mission_id === missionId && p.exec_state === "pending_exec"
                && p.tool === e.toolCall.name) {
              p.exec_state = "executing";
              this.syncApprovalOp(p, "executing");
              this.persist();
            }
          }
        }
        if (e.type === "tool:after_execute") {
          // Execuția live închide executing pentru misiunea curentă.
          for (const p of this.approvals.values()) {
            if (p.mission_id === missionId
                && (p.exec_state === "pending_exec" || p.exec_state === "executing")
                && p.tool === e.result.toolName) {
              p.exec_state = "executed";
              this.syncApprovalOp(p, e.result.isError ? "error" : "done");
              if (rec.state === "approved_pending_exec") {
                rec.state = "running";
                this.syncMissionOp(rec, "running");
              }
              this.persist();
            }
          }
        }
        // Stream live spre app: FSM, tokeni, răspuns parțial, tool-uri.
        if (e.type === "turn:state_transition") {
          this.publishStream("fsm", { from: e.from, to: e.to }, missionId);
        } else if (e.type === "provider:stream" && e.event.type === "text_delta") {
          this.publishStream("text_delta", { delta: e.event.delta }, missionId);
        } else if (e.type === "provider:stream" && e.event.type === "tool_call_begin") {
          if (e.event.name === "final_answer") { finalArgs = ""; finalToolId = e.event.id; }
          this.publishStream("tool_begin", { name: e.event.name }, missionId);
        } else if (e.type === "provider:stream" && e.event.type === "tool_call_delta") {
          if (e.event.id === finalToolId) {
            finalArgs += e.event.args;
            this.publishStream("answer_partial",
              { text: partialAnswer(finalArgs) }, missionId);
          }
        } else if (e.type === "tool:before_execute") {
          this.publishStream("tool_execute", { name: e.toolCall.name }, missionId);
        } else if (e.type === "tool:after_execute") {
          this.publishStream("tool_result",
            { name: e.result.toolName, is_error: e.result.isError,
              output: e.result.output.slice(0, 500) }, missionId);
        } else if (e.type === "final_answer") {
          this.publishStream("answer_final", { text: e.text }, missionId);
        }
        this.events.append(`loop:${e.type}`,
          { ...(e as unknown as Record<string, unknown>) }, missionId);
        for (const f of subs) f(e);
      },
      subscribe: (fn: (e: LoopEvent) => void) => { subs.add(fn); return () => subs.delete(fn); },
    };

    const toolSelector: ToolSelector = {
      selectTools: async (_q, all) => all,
      alwaysAvailable: () => this.tools(),
    };
    // Context real (optimizarea 2): fereastră din env, compaction la 0.65×,
    // fără pragul entries<=12 care o făcea moartă.
    const compaction: CompactionStrategy = {
      settings: { keepRecentTokens: 1500, reserveTokens: 1024 },
      shouldCompact: (ctxTokens, window) => ctxTokens > window * 0.65,
      prepare: (entries) => {
        if (entries.length < 2) return undefined;
        const est = (m?: Message) => Math.ceil((m?.content?.length ?? 0) / CHARS_PER_TOKEN);
        let kept = 0;
        let cut = entries.length - 1;
        while (cut > 0 && kept + est(entries[cut]?.message) <= 1500) {
          kept += est(entries[cut]?.message);
          cut--;
        }
        // cut = ultimul entry de rezumat; păstrăm sufixul (cel puțin ultimul).
        let summarize = entries.slice(0, cut + 1);
        let keep = entries.slice(cut + 1);
        if (!keep.length) {
          // Ultimul mesaj singur depășește keepRecent: îl păstrăm trunchiat,
          // restul intră în rezumat — altfel compaction ar fi din nou moartă.
          keep = entries.slice(-1);
          summarize = entries.slice(0, -1);
          const last = keep[0]?.message;
          if (last?.content && last.content.length > 3750) {
            last.content = last.content.slice(0, 3750) + "\n[trunchiat la compaction]";
          }
        }
        if (!summarize.length) return undefined;
        // Systemul cu context injectat uriaș intră în rezumat: îl trunchiem
        // pe loc, altfel build-ul îl reintroduce întreg și compaction e decor.
        const sys = entries[0]?.message;
        if (sys?.role === "system" && (sys.content?.length ?? 0) > 3000) {
          sys.content = sys.content!.slice(0, 1200)
            + "\n[context injectat compactat — esența e în rezumat]";
        }
        return {
          firstKeptEntryId: keep[0]?.id ?? "",
          messagesToSummarize: summarize.map((e) => e.message).filter((m): m is Message => !!m),
          turnPrefixMessages: [], isSplitTurn: false,
          tokensBefore: summarize.reduce((s2, e) => s2 + est(e.message), 0),
          fileOps: { readFiles: [], modifiedFiles: [] },
          settings: { keepRecentTokens: 1500, reserveTokens: 1024 },
        };
      },
      generateSummary: async (prep) => ({
        summary: prep.messagesToSummarize
          .map((m) => `${m.role}: ${(m.content ?? "").slice(0, 200)}`).join("\n"),
        firstKeptEntryId: prep.firstKeptEntryId, tokensBefore: prep.tokensBefore,
        fileOps: prep.fileOps,
      }),
    };
    const core = this;
    const budget: TokenBudget = {
      limit: this.budgetLimit,
      get used() { return core.budgetUsed; },
      get remaining() { return Math.max(0, core.budgetLimit - core.budgetUsed); },
      get exhausted() { return core.budgetUsed >= core.budgetLimit; },
      get warningLevel() {
        return core.budgetUsed > core.budgetLimit * 0.9 ? "critical" as const
          : core.budgetUsed > core.budgetLimit * 0.75 ? "warning" as const : "normal" as const;
      },
      consume(input, output) {
        core.rollBudgetIfNewDay();
        core.budgetUsed += input + output;
      },
      estimate: (t) => Math.ceil(t.length / CHARS_PER_TOKEN),
    };

    const deps: LoopDeps = {
      models: [{
        name: this.modelMode === "local" ? this.cfg.model : "mock-determinist",
        callModel: this.callModel,
        charsPerToken: CHARS_PER_TOKEN,
        maxContextTokens: this.contextTokens,
      }],
      toolExecutor: (tc) => this.executeTool(tc),
      toolRegistry: { get: (n) => this.tools().find((t) => t.name === n), list: () => this.tools() },
      bus, cwd: this.cfg.sandboxDir, maxTurns: 8,
      maxOutputTokens: this.maxOutputTokens,
      systemPrompt: [
        "Ești Hades, agentul personal al lui Lord. Răspunzi în română, scurt și direct.",
        "Ai tool-uri în sandbox: list_files, read_file (read-only), write_file (cere aprobarea lui Lord)" +
        (this.cfg.piBin ? ", delegate_to_pi (sub-sarcină read-only la pi, prin poartă, raport în buclă)." : "."),
        "Când misiunea e gata, cheamă final_answer cu dovada. Nu inventa rezultate de tool.",
      ].join("\n") + this.features.contextFor(rec.conversation_id)
        + (this.features.goal(rec.goal_id)
          ? `\n[Misiune legată de obiectivul: ${this.features.goal(rec.goal_id)!.title}]` : ""),
      memoryRetriever: this.retriever,
      toolSelector, compaction, budget,
      permissionGate: this.gate,
      self: {
        assess: async (input) => {
          // Fără PAD inventat: doar surprisal/rpe din semnale reale.
          const surprisal = Math.min(1, input.turnTokensUsed / 4000
            + (input.stopReason === "fatal_error" ? 0.8 : 0.1));
          return {
            surprisal: Number(surprisal.toFixed(3)),
            rpe: Number((input.toolResultCount > 0 ? 0.2 : -0.1).toFixed(3)),
            slowPath: input.stopReason === "fatal_error",
            note: "SELF: surprisal/rpe din tokeni, tool-uri, stopReason",
          };
        },
      },
    };

    void (async () => {
      try {
        const result = await runSotaLoop(deps, missionText);
        this.tokens.prompt += result.realTokens?.input ?? 0;
        this.tokens.completion += result.realTokens?.output ?? 0;
        this.tokens.total += result.totalTokens;
        this.self = result.self ?? null;
        this.lastResult = {
          text: result.text, stopReason: result.stopReason,
          totalTokens: result.totalTokens, finished_at: nowIso(),
        };
        rec.state = "done";
        this.syncMissionOp(rec, "done");
        this.features.appendMessage(rec.conversation_id, "hades", result.text, missionId);
        this.missionState = "done";
        this.loopState = TurnState.DONE;
        this.recordMissionHistory(text, result);
        this.publishStream("mission_end",
          { text: result.text, stop_reason: result.stopReason }, missionId);
        this.events.append("mission:end", {
          stopReason: result.stopReason, totalTokens: result.totalTokens,
          text_len: result.text.length,
          trace: result.trace.map((t) => `${t.state}(${t.event})`),
        }, missionId);
      } catch (err) {
        rec.state = "error";
        this.syncMissionOp(rec, "error", String(err).slice(0, 200));
        this.missionState = "error";
        this.loopState = TurnState.DONE;
        this.lastResult = {
          text: `Eroare: ${String(err)}`, stopReason: "fatal_error",
          totalTokens: 0, finished_at: nowIso(),
        };
        this.publishStream("mission_error", { error: String(err).slice(0, 500) }, missionId);
        this.events.append("mission:error", { error: String(err).slice(0, 500) }, missionId);
      }
      this.memory.flushAccessCounts();
      this.persist();
      this.drainQueue();
    })();
  }

  status() {
    this.rollBudgetIfNewDay();
    const health = this.memory.health(); // o singură dată, cu cache
    const queue = [...this.missions.values()].filter((m) => m.state === "queued");
    const current = this.missionId ? this.missions.get(this.missionId) : undefined;
    return {
      agent: "Hades",
      version: "0.20.0",
      state: this.missionState === "running"
        ? `misiune în lucru (${this.loopState})`
        : this.missionState === "done" ? "ultima misiune încheiată" : "în așteptare",
      mission: this.missionState === "running" ? this.mission : null,
      mission_state: this.missionState,
      mission_id: this.missionId,
      mission_record_state: current?.state ?? null,
      queue: queue.map((q) => ({ id: q.id, text: q.text, queued_at: q.queued_at })),
      queue_length: queue.length,
      approvals: this.approvalsSummary(),
      brain: {
        name: "loop-v8 + memorie Simi/1-one adaptată (RMF, proposal-first)",
        facts: this.memoryCount(), healthy: true,
        health: health.overall,
        proposals_pending: health.proposals_pending,
      },
      memory: health,
      devices: { PC: true },
      services: { "meow-core": true, "model local": this.modelMode === "local" },
      updated_at: nowIso(),
      loop_state: this.loopState,
      tokens: { ...this.tokens },
      budget: {
        limit: this.budgetLimit, used: this.budgetUsed,
        remaining: Math.max(0, this.budgetLimit - this.budgetUsed),
        day: this.budgetDay,
      },
      context: {
        window: this.contextTokens, chars_per_token: CHARS_PER_TOKEN,
        max_output_tokens: this.maxOutputTokens,
      },
      compactions: this.compactions,
      conversations: this.features.conversations().conversations.length,
      active_conversation_id: this.features.activeId(),
      goals_active: this.features.goals().filter((g) => g.state === "active").length,
      jobs_enabled: this.features.jobs().filter((j) => j.enabled).length,
      artifacts: this.artifacts.list().length,
      identity: this.identity(),
      events_integrity: this.eventsIntegrity,
      self: this.self,
      model_mode: this.modelMode,
      providers: providerStatus(this.providers, this.providerBudgets),
      active_provider: this.activeProviderId,
      providers_error: this.providersError,
      model_alert: this.modelAlert,
      model_forced_mock: this.cfg.forceMock,
      model: this.modelMode === "local" ? this.cfg.model : "mock-determinist",
      last_result: this.lastResult,
      source: "meow-core",
      test: false,
    };
  }

  /**
   * Status public-safe pentru GET /status.json (fără token): ALLOWLIST
   * explicit de stare neconfidențială — stare FSM, model_mode, contoare,
   * health, versiune, approvals_count, queue_length, timestamps.
   * NICIODATĂ aici: textul misiunii active, textele din coadă, last_result,
   * summary-uri de aprobări (pot conține nume de fișiere/destinatari),
   * identity (vibe), self.note, id-uri de misiune/conversație.
   * Statusul complet e doar autentificat: GET /status (perm read).
   * Câmpurile păstrate sunt cele de care au nevoie widgetul/app-ul
   * neautentificat + PWA-ul fără pairing (brain/memory/tokens/budget/
   * services sunt doar contoare/health).
   */
  statusPublic() {
    const s = this.status();
    return {
      agent: s.agent,
      version: s.version,
      state: s.state,
      mission_state: s.mission_state,
      mission_record_state: s.mission_record_state,
      loop_state: s.loop_state,
      model: s.model,
      model_mode: s.model_mode,
      model_alert: s.model_alert,
      model_forced_mock: s.model_forced_mock,
      queue_length: s.queue_length,
      approvals_count: s.approvals.length,
      brain: s.brain,
      memory: s.memory,
      devices: s.devices,
      services: s.services,
      tokens: s.tokens,
      budget: s.budget,
      compactions: s.compactions,
      conversations: s.conversations,
      goals_active: s.goals_active,
      jobs_enabled: s.jobs_enabled,
      artifacts: s.artifacts,
      events_integrity: { ok: s.events_integrity.ok },
      updated_at: s.updated_at,
      source: s.source,
      test: s.test,
    };
  }
}
