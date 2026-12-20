/**
 * ⚡ SOTA Agent Loop v8
 *
 * v8 (2026-12-18): fix typecheck compaction (Message|undefined), env doar injectat
 * (fără `process` — bucla rămâne pură), token accounting cumulat pe toate apelurile
 * model din RUN (nu doar ultimul), stare SELF între SAVE și RESPOND (surprisal/RPE/PAD
 * prin hook-uri opționale injectate; slow-path flag decis de hook, nu de buclă).
 * v7 = v6 (toate fix-urile + toate pattern-urile v3/v4/v5)
 * + query.ts (LocoAgent) production gaps:
 *
 *   1. REACTIVE COMPACTION   — detectează overflow mid-turn și compactează fără a pierde tura
 *   2. REAL TOKEN TRACKING   — folosește usage.input_tokens de la API, nu estimare
 *   3. MAX OUTPUT TOKENS RECOVERY — retry cu mesaj de continuare când modelul atinge limita
 *   4. TURN-LEVEL BUDGET     — buget per tură + auto-continue
 *   5. MICRO-COMPACTION      — boundary markers între cicluri tool use
 *   6. STOP HOOKS            — executate când bucla se oprește (succes sau eroare)
 *   7. POST-SAMPLING HOOKS   — executate după fiecare răspuns al modelului
 *   8. CONTENT REPLACEMENT   — tracking ce tool results pot fi colapsate
 *   9. STREAMING TOOL EXEC   — suport pentru tool-uri care produc output progresiv
 *  10. ESCALATED MAX TOKENS  — retry cu max_tokens mărit când modelul lovește limita
 *
 * INVARIANTE (păstrate din v6):
 *   - Bucla e pură — nu importă UI, FS, rețea, provider concret
 *   - Totul e injectat prin LoopDeps
 *   - Comunică doar prin EventBus + hooks
 *   - Entry-based state pentru compaction corect
 *   - 8-stare state machine declarativă
 */

// ═══════════════════════════════════════════════════════════════════
// TYPES
// ═══════════════════════════════════════════════════════════════════

export interface Message {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | null;
  tool_calls?: ToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface ToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface ToolDefinition {
  name: string;
  description: string;
  readOnly?: boolean;
  /** v7: dacă tool-ul suportă streaming output */
  streaming?: boolean;
  /** v7: dimensiunea maximă a output-ului înainte de content replacement */
  maxResultSize?: number;
  parameters: {
    type: 'object';
    properties: Record<string, { type: string; description: string }>;
    required?: string[];
  };
}

export interface ToolResult {
  toolCallId: string;
  toolName: string;
  output: string;
  isError: boolean;
  durationMs: number;
  /** v7: output progresiv (dacă tool-ul e streaming) */
  streamingOutput?: AsyncIterable<string>;
}

// ─── AgentBrain ────────────────────────────────────────

export interface AgentBrain {
  evaluation: string;
  memory: string;
  nextGoal: string;
  intent?: string;
}

// ─── Entry-based state ─────────────────────────────────

export interface MessageEntry {
  id: string;
  parentId: string;
  type: 'message' | 'compaction' | 'micro_compact' | 'system';
  message?: Message;
  timestamp: number;
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
  /** v7: raw usage from API (authoritative) */
  rawUsage?: { input_tokens: number; output_tokens: number };
  summary?: string;
  firstKeptEntryId?: string;
  tokensBefore?: number;
  fileOps?: { readFiles: string[]; modifiedFiles: string[] };
  /** v7: micro-compaction: ce tool IDs au fost eliminate */
  removedToolIds?: string[];
}

// ─── Streaming ─────────────────────────────────────────

export type StreamEvent =
  | { type: 'text_delta'; delta: string }
  | { type: 'reasoning_delta'; delta: string }
  | { type: 'tool_call_begin'; id: string; name: string }
  | { type: 'tool_call_delta'; id: string; args: string }
  | { type: 'tool_call_end'; id: string; arguments: Record<string, unknown> }
  | { type: 'stop'; finishReason: string }
  | { type: 'error'; message: string; status?: number }
  | { type: 'stream:tool_detected'; name: string; params: Record<string, string> }
  | { type: 'bash:auto_fixed'; original: string; fixed: string };

export interface CallModelResult {
  text: string;
  toolCalls: ToolCall[];
  finishReason: string;
  usage: { promptTokens: number; completionTokens: number; totalTokens: number };
  /** v7: raw usage from API — THE authoritative source for token tracking */
  rawUsage?: { input_tokens: number; output_tokens: number };
}

export interface StreamCallbacks {
  onToken: (delta: string) => void;
  onReasoning: (delta: string) => void;
  onToolCallBegin: (id: string, name: string) => void;
  onToolCallDelta: (id: string, args: string) => void;
}

export type CallModel = (
  messages: Message[],
  options: {
    tools: ToolDefinition[];
    signal: AbortSignal;
    maxTokens: number;
    callbacks: StreamCallbacks;
  }
) => Promise<CallModelResult>;

// ─── Model Chain ───────────────────────────────────────

export interface ModelEntry {
  name: string;
  callModel: CallModel;
  charsPerToken: number;
  maxContextTokens: number;
}

// ─── Tool Execution ────────────────────────────────────

export interface ToolExecuteContext {
  cwd: string;
  signal: AbortSignal;
  env: Record<string, string>;
}

export type ToolExecutor = (
  toolCall: ToolCall,
  ctx: ToolExecuteContext
) => Promise<{ output: string; isError: boolean; durationMs: number }>;

/** v7: executor care suportă streaming output */
export type StreamingToolExecutor = (
  toolCall: ToolCall,
  ctx: ToolExecuteContext
) => Promise<{ output: string; streamingOutput?: AsyncIterable<string>; isError: boolean; durationMs: number }>;

// ─── RAG Tool Selection ────────────────────────────────

export interface ToolSelector {
  selectTools(
    query: string,
    allTools: ToolDefinition[],
    intent?: string,
    topK?: number,
  ): Promise<ToolDefinition[]>;
  alwaysAvailable(): ToolDefinition[];
}

// ─── Memory Retriever ──────────────────────────────────

export interface MemoryRetriever {
  retrieve(query: string, topK?: number): Promise<string | null>;
}

// ─── Compaction ────────────────────────────────────────

export interface CompactionSettings {
  keepRecentTokens: number;
  reserveTokens: number;
}

export interface CompactionPreparation {
  firstKeptEntryId: string;
  messagesToSummarize: Message[];
  turnPrefixMessages: Message[];
  isSplitTurn: boolean;
  tokensBefore: number;
  previousSummary?: string;
  fileOps: { readFiles: string[]; modifiedFiles: string[] };
  settings: CompactionSettings;
}

export interface CompactionResult {
  summary: string;
  firstKeptEntryId: string;
  tokensBefore: number;
  fileOps: { readFiles: string[]; modifiedFiles: string[] };
}

export interface CompactionStrategy {
  settings: CompactionSettings;
  prepare(entries: MessageEntry[]): CompactionPreparation | undefined;
  generateSummary(
    preparation: CompactionPreparation,
    summarizeFn: (messages: Message[], previousSummary?: string) => Promise<string>,
  ): Promise<CompactionResult>;
  shouldCompact(contextTokens: number, contextWindow: number): boolean;
}

// ─── v7: Reactive Compaction ───────────────────────────

export interface ReactiveCompactionResult {
  /** Mesajele post-compaction */
  messages: Message[];
  /** Summary generat */
  summary: string;
  /** Tokeni înainte de compactare */
  tokensBefore: number;
  /** Noul firstKeptEntryId */
  firstKeptEntryId: string;
}

export interface ReactiveCompactionStrategy {
  /**
   * Încearcă compactare reactivă când API-ul returnează overflow.
   * @param messages Mesajele curente (care au cauzat overflow)
   * @param hasAttempted true dacă s-a mai încercat în această tură
   * @param summarizeFn Funcția de sumarizare LLM
   * @returns Rezultatul compactării sau undefined dacă nu se poate
   */
  tryCompact(
    messages: Message[],
    hasAttempted: boolean,
    summarizeFn: (messages: Message[], previousSummary?: string) => Promise<string>,
  ): Promise<ReactiveCompactionResult | undefined>;
}

// ─── Recovery ──────────────────────────────────────────

export type ErrorClass = 'overflow' | 'retryable' | 'fatal' | 'max_output_tokens';

export interface RecoveryAction {
  classification: ErrorClass;
  retryDelayMs?: number;
  isContextOverflow?: boolean;
}

export interface RecoveryStrategy {
  classifyError(err: unknown, modelContextWindow: number): RecoveryAction;
  isRetryableAssistantError(message: Message & { errorMessage?: string }): boolean;
  /** v7: detectează dacă o eroare e de tip max_output_tokens */
  isMaxOutputTokensError?(message: string): boolean;
  /** v7: detectează dacă un mesaj e prompt-too-long (pentru reactive compaction) */
  isOverflowMessage?(messageContent: string): boolean;
}

// ─── Token Budget ──────────────────────────────────────

export interface TokenBudget {
  readonly limit: number;
  readonly used: number;
  readonly remaining: number;
  readonly exhausted: boolean;
  readonly warningLevel: 'normal' | 'warning' | 'critical';
  consume(input: number, output: number): void;
  estimate(text: string): number;
}

/** v7: Turn-level token budget — separat de budget-ul global */
export interface TurnBudget {
  /** Tokeni alocați pentru această tură */
  readonly limit: number;
  /** Tokeni consumați în această tură */
  readonly used: number;
  /** Mai poate continua tura? */
  readonly canContinue: boolean;
  /** Consumă tokeni din output */
  consumeOutput(tokens: number): void;
  /** Resetează pentru o tură nouă */
  reset(): void;
}

// ─── Turn State Machine ────────────────────────────────

export enum TurnState {
  RESTORE = 'RESTORE',
  COMPACT = 'COMPACT',
  CLASSIFY = 'CLASSIFY',
  BUILD = 'BUILD',
  RUN = 'RUN',
  SAVE = 'SAVE',
  SELF = 'SELF',
  RESPOND = 'RESPOND',
  DONE = 'DONE',
}

export const TURN_TRANSITIONS: Record<string, Record<string, TurnState>> = {
  [TurnState.RESTORE]: { ok: TurnState.COMPACT },
  [TurnState.COMPACT]: { ok: TurnState.CLASSIFY, skipped: TurnState.CLASSIFY },
  [TurnState.CLASSIFY]: { ok: TurnState.BUILD },
  [TurnState.BUILD]: { ok: TurnState.RUN },
  [TurnState.RUN]: {
    ok: TurnState.SAVE,
    /** v8: done trece prin SAVE → SELF → RESPOND, nu sare peste ele */
    shortcut: TurnState.SAVE,
    /** v7: reactive compact + retry same state */
    retry: TurnState.RUN,
  },
  [TurnState.SAVE]: { ok: TurnState.SELF },
  [TurnState.SELF]: { ok: TurnState.RESPOND, slow_path: TurnState.RESPOND },
  [TurnState.RESPOND]: { ok: TurnState.DONE },
};

// ─── v8: SELF (surprisal/RPE/PAD, hook-uri injectate) ──

/** Intrarea dată hook-ului SELF după SAVE, înainte de RESPOND. */
export interface SelfStateInput {
  userMessage: string;
  finalText: string;
  stopReason: LoopResult['stopReason'];
  toolResultCount: number;
  turnTokensUsed: number;
  brain: AgentBrain;
}

/** Evaluarea SELF. Pragurile/politica sunt ale hook-ului, nu ale buclei. */
export interface SelfAssessment {
  surprisal?: number;
  rpe?: number;
  /** true = hook-ul cere calea lentă (reflect/evolve) după acest tur */
  slowPath?: boolean;
  pad?: { pleasure: number; arousal: number; dominance: number; trust: number };
  note?: string;
}

export interface SelfHooks {
  assess?: (input: SelfStateInput, ctx: TurnContext) => Promise<SelfAssessment | void>;
  onSlowPath?: (assessment: SelfAssessment, ctx: TurnContext) => Promise<void>;
}

export interface StateTraceEntry {
  state: TurnState;
  startedAt: number;
  durationMs: number;
  event: string;
  error?: string;
}

// ─── Turn Context ──────────────────────────────────────

export interface TurnContext {
  msg: string;
  sessionKey: string;
  state: TurnState;
  turnId: string;
  turnIndex: number;

  entries: MessageEntry[];
  messages: Message[];
  brain: AgentBrain;
  systemPrompt: string;
  modelIndex: number;

  selectedTools: ToolDefinition[];

  modelResult?: CallModelResult;
  toolResults: ToolResult[];
  finalText: string;
  stopReason: LoopResult['stopReason'];
  done: boolean;

  pendingMessages: string[];
  hadInjections: boolean;

  trace: StateTraceEntry[];

  retryAttempt: number;
  overflowRecoveryAttempted: boolean;
  willRetry: boolean;

  // v5 production state
  toolBuf: ToolStreamBuffer;
  resultSink: ToolResultSink;
  detectedTools: DetectedToolCall[];
  totalWaitTime: number;

  // ─── v7: query.ts patterns ──────────────────────────
  /** Tokeni consumați în această tură (din API usage real) */
  turnTokensUsed: number;
  /** Max output tokens recovery attempts în această tură */
  maxOutputTokensRecoveryCount: number;
  /** S-a încercat deja reactive compact? */
  reactiveCompactAttempted: boolean;
  /** S-a încercat escalated max tokens? */
  escalatedMaxTokens: boolean;
  /** Tool IDs eliminate prin micro-compaction */
  microCompactedToolIds: string[];
  /** Tool results care nu trebuie colapsate (prea importante) */
  preservedToolResults: Set<string>;
  /** Ultimul finish reason — pentru detectare max_output_tokens */
  lastFinishReason: string;
  // ─── v8: token accounting cumulat + SELF ────────────
  /** Suma usage pe TOATE apelurile model din RUN (fix: v7 număra doar ultimul) */
  usageTotals: { promptTokens: number; completionTokens: number; realInput: number; realOutput: number; modelCalls: number };
  selfAssessment?: SelfAssessment;
  slowPathTriggered: boolean;
}

// ─── Pending Queue ─────────────────────────────────────

export interface PendingQueue {
  enqueue(sessionKey: string, message: string): void;
  drain(sessionKey: string, maxItems?: number): string[];
  hasPending(sessionKey: string): boolean;
}

// ─── Event Bus ─────────────────────────────────────────

export type LoopEvent =
  | { type: 'session:before_start'; sessionId: string }
  | { type: 'session:after_end'; sessionId: string; totalTurns: number }
  | { type: 'turn:before_start'; turnIndex: number }
  | { type: 'turn:after_end'; turnIndex: number; done: boolean; willRetry: boolean }
  | { type: 'turn:state_transition'; from: TurnState; to: TurnState; event: string; durationMs: number }
  | { type: 'turn:state_error'; state: TurnState; error: string }
  | { type: 'context:inject'; userMessage: string; injectedContext?: string }
  | { type: 'context:injected'; contextLength: number }
  | { type: 'classify:intent'; intent: string; confidence: number }
  | { type: 'tools:selected'; count: number; method: 'rag' | 'fallback'; query: string }
  | { type: 'compaction:prepared'; savedTokens: number; isSplitTurn: boolean }
  | { type: 'compaction:applied'; firstKeptEntryId: string; tokensBefore: number; willRetry: boolean }
  | { type: 'compaction:skipped'; reason: string }
  | { type: 'reactive_compact:start'; tokensBefore: number }
  | { type: 'reactive_compact:applied'; tokensBefore: number; hasAttempted: boolean }
  | { type: 'reactive_compact:skipped'; reason: string }
  | { type: 'micro_compact:applied'; removedToolCount: number; savedTokens: number }
  | { type: 'max_tokens:escalate'; from: number; to: number }
  | { type: 'max_tokens:recovery'; attempt: number; maxAttempts: number }
  | { type: 'budget:warning'; usedPercent: number }
  | { type: 'budget:exhausted' }
  | { type: 'turn_budget:exhausted'; used: number; limit: number }
  | { type: 'provider:before_call'; modelName: string; modelIndex: number }
  | { type: 'provider:after_call'; modelName: string; usage: { promptTokens: number; completionTokens: number; totalTokens: number }; realTokens?: { input: number; output: number } }
  | { type: 'provider:fallback'; from: string; to: string; reason: string }
  | { type: 'provider:stream'; event: StreamEvent }
  | { type: 'brain:updated'; brain: AgentBrain }
  | { type: 'tools:before_batch'; count: number; readOnlyCount: number }
  | { type: 'tools:after_batch'; results: ToolResult[] }
  | { type: 'tool:before_execute'; toolCall: ToolCall }
  | { type: 'tool:after_execute'; result: ToolResult }
  | { type: 'tool:blocked'; toolCall: ToolCall; reason: string }
  | { type: 'tool:sunk'; toolName: string; truncated: boolean; originalLength: number }
  | { type: 'tool:verified'; toolName: string; passed: boolean; reason?: string }
  | { type: 'injection:received'; sessionKey: string; messageCount: number }
  | { type: 'auto_retry:start'; attempt: number; maxAttempts: number; delayMs: number; errorMessage: string }
  | { type: 'auto_retry:end'; success: boolean; attempt: number; finalError?: string }
  | { type: 'checkpoint:save'; id: string }
  | { type: 'checkpoint:restore'; id: string; restoredToolCount: number }
  | { type: 'checkpoint:save_failed'; id: string; error: string }
  | { type: 'consolidation:start'; sessionKey: string }
  | { type: 'consolidation:end'; sessionKey: string; savedTokens: number }
  | { type: 'post_sampling:hook_run'; hookCount: number }
  | { type: 'stop_hook:success'; text: string }
  | { type: 'stop_hook:failure'; reason: string }
  | { type: 'self:assessed'; assessment: SelfAssessment }
  | { type: 'self:slow_path'; assessment: SelfAssessment }
  | { type: 'self:error'; error: string }
  | { type: 'final_answer'; text: string }
  | { type: 'error:fatal'; message: string }
  | { type: 'error:recoverable'; message: string; attempt: number; classification: ErrorClass };

export interface EventBus {
  emit(event: LoopEvent): void;
  subscribe(fn: (event: LoopEvent) => void): () => void;
}

// ─── Permission Gate ───────────────────────────────────

export interface PermissionGate {
  check(toolCall: ToolCall, ctx: ToolExecuteContext): Promise<{ allowed: boolean; reason?: string }>;
}

// ─── Session Store ─────────────────────────────────────

export interface SessionStore {
  id: string;
  entries: MessageEntry[];
  metadata: Record<string, unknown>;
  save(): Promise<void>;
  restore(id: string): Promise<MessageEntry[]>;
}

// ═══════════════════════════════════════════════════════════════════
// LOOP DEPS v7
// ═══════════════════════════════════════════════════════════════════

export interface LoopDeps {
  // ─── Obligatorii ──────────────────────────────────
  models: ModelEntry[];
  toolExecutor: ToolExecutor;
  toolRegistry: { get(name: string): ToolDefinition | undefined; list(): ToolDefinition[] };
  bus: EventBus;
  cwd: string;

  // ─── Opționale ────────────────────────────────────
  systemPrompt?: string;
  maxTurns?: number;
  maxOutputTokens?: number;
  /** v7: max_output_tokens escalat (folosit când modelul lovește limita) */
  escalatedMaxOutputTokens?: number;
  abortSignal?: AbortSignal;
  env?: Record<string, string>;

  // ─── Straturi avansate ────────────────────────────
  memoryRetriever?: MemoryRetriever;
  toolSelector?: ToolSelector;
  compaction?: CompactionStrategy;
  /** v7: reactive compaction strategy */
  reactiveCompaction?: ReactiveCompactionStrategy;
  recovery?: RecoveryStrategy;
  budget?: TokenBudget;
  /** v7: turn-level budget */
  turnBudget?: TurnBudget;
  permissionGate?: PermissionGate;
  pendingQueue?: PendingQueue;
  session?: SessionStore;

  // ─── Hooks ────────────────────────────────────────
  onBeforeClassify?: (ctx: TurnContext) => Promise<void>;
  onAfterClassify?: (ctx: TurnContext) => Promise<void>;
  onBeforeBuild?: (ctx: TurnContext) => Promise<void>;
  onAfterBuild?: (ctx: TurnContext) => Promise<void>;
  onAfterRun?: (ctx: TurnContext) => Promise<void>;
  onBeforeSave?: (ctx: TurnContext) => Promise<void>;

  /** v7: rulat după fiecare răspuns al modelului (query.ts post-sampling hooks) */
  onPostSampling?: (messages: Message[], ctx: TurnContext) => Promise<void>;
  /** v7: rulat când bucla se oprește cu eroare */
  onStopFailure?: (reason: string, ctx: TurnContext) => Promise<void>;
  /** v7: rulat când bucla se oprește cu succes */
  onStopSuccess?: (result: LoopResult) => Promise<void>;

  /** v8: hook-uri SELF (surprisal/RPE/PAD); opțional, bucla rămâne pură */
  self?: SelfHooks;

  // ─── Observabilitate ──────────────────────────────
  traceId?: string;
}

export interface LoopResult {
  text: string;
  turnCount: number;
  toolResults: ToolResult[];
  totalTokens: number;
  /** v7: tokeni reali din API (nu estimare) */
  realTokens?: { input: number; output: number };
  budgetExhausted: boolean;
  traceId: string;
  stopReason: 'final_answer' | 'no_tool_calls' | 'max_turns' | 'budget_exhausted' | 'aborted' | 'fatal_error' | 'max_output_tokens' | 'prompt_too_long' | 'reactive_compact_exhausted';
  fileOps: { readFiles: string[]; modifiedFiles: string[] };
  trace: StateTraceEntry[];
  sinkStats: { totalStored: number; totalCharsSaved: number };
  /** v8: evaluarea SELF a ultimului tur, dacă hook-ul a rulat */
  self?: SelfAssessment;
}

// ═══════════════════════════════════════════════════════════════════
// P0 PRODUCTION PATTERNS (v5)
// ═══════════════════════════════════════════════════════════════════

// ─── ToolStreamBuffer (Ryan) ────────────────────────────

interface DetectedToolCall {
  textBefore: string;
  raw: string;
  name: string;
  params: Record<string, string>;
}

const TOOL_REGEX = /\[TOOL:(\w+)\|([^\]]+)\]/;
const STREAM_MAX_BUFFER = 8192;

function parseParams(raw: string): Record<string, string> {
  const params: Record<string, string> = {};
  let i = 0;
  const len = raw.length;
  while (i < len) {
    while (i < len && (raw[i] === ' ' || raw[i] === ',' || raw[i] === ';' || raw[i] === '|')) i++;
    if (i >= len) break;
    const eqIdx = raw.indexOf('=', i);
    if (eqIdx === -1) break;
    const key = raw.slice(i, eqIdx).trim();
    if (!key) { i = eqIdx + 1; continue; }
    i = eqIdx + 1;
    let value: string;
    if (i < len && (raw[i] === '"' || raw[i] === "'")) {
      const quote = raw[i]; i++;
      let valEnd = i;
      while (valEnd < len && raw[valEnd] !== quote) {
        if (raw[valEnd] === '\\' && valEnd + 1 < len) valEnd++;
        valEnd++;
      }
      value = raw.slice(i, valEnd);
      i = valEnd + 1;
    } else {
      let valEnd = i;
      while (valEnd < len && raw[valEnd] !== ',' && raw[valEnd] !== ';' && raw[valEnd] !== '|') valEnd++;
      value = raw.slice(i, valEnd).trim();
      i = valEnd;
    }
    params[key] = value;
  }
  return params;
}

function isPartialToolPrefix(s: string): boolean {
  if (!s) return false;
  const marker = '[TOOL:';
  if (s.length <= marker.length && marker.startsWith(s)) return true;
  if (s.startsWith(marker) && !s.includes(']')) return true;
  return false;
}

class ToolStreamBuffer {
  private buffer = '';
  feed(chunk: string): Array<{ type: 'text'; text: string } | { type: 'tool'; call: DetectedToolCall }> {
    this.buffer += chunk;
    if (this.buffer.length > STREAM_MAX_BUFFER && !TOOL_REGEX.test(this.buffer)) {
      const lastBracket = this.buffer.lastIndexOf('[');
      if (lastBracket !== -1) {
        const tail = this.buffer.slice(lastBracket);
        if (isPartialToolPrefix(tail)) {
          const text = this.buffer.slice(0, lastBracket);
          this.buffer = tail;
          return text ? [{ type: 'text', text }] : [];
        }
      }
      const text = this.buffer; this.buffer = '';
      return text ? [{ type: 'text', text }] : [];
    }
    const results: Array<{ type: 'text'; text: string } | { type: 'tool'; call: DetectedToolCall }> = [];
    let match: RegExpExecArray | null;
    while ((match = TOOL_REGEX.exec(this.buffer)) !== null) {
      const textBefore = this.buffer.slice(0, match.index);
      const params = parseParams(match[2]);
      if (textBefore) results.push({ type: 'text', text: textBefore });
      results.push({ type: 'tool', call: { textBefore, raw: match[0], name: match[1], params } });
      this.buffer = this.buffer.slice(match.index + match[0].length);
    }
    if (this.buffer.length > 0) {
      const lastBracket = this.buffer.lastIndexOf('[');
      if (lastBracket !== -1) {
        const tail = this.buffer.slice(lastBracket);
        if (isPartialToolPrefix(tail)) {
          const text = this.buffer.slice(0, lastBracket);
          this.buffer = tail;
          if (text) results.push({ type: 'text', text });
        } else {
          results.push({ type: 'text', text: this.buffer }); this.buffer = '';
        }
      } else if (!this.hasPendingTool()) {
        results.push({ type: 'text', text: this.buffer }); this.buffer = '';
      }
    }
    return results;
  }
  flush(): string { const r = this.buffer; this.buffer = ''; return r; }
  hasPendingTool(): boolean { return /\[TOOL:/.test(this.buffer); }
  reset(): void { this.buffer = ''; }
}

// ─── ToolResultSink (Ryan) ──────────────────────────────

const SUMMARY_MAX_CHARS = 500;

interface StoredResult { handle: string; toolName: string; fullOutput: string; timestamp: number; }

class ToolResultSink {
  private store = new Map<string, StoredResult>();
  private counter = 0;
  sink(toolName: string, output: string): { text: string; handle?: string; truncated: boolean; originalLength: number } {
    if (!output || output.length <= SUMMARY_MAX_CHARS) {
      return { text: output || '(no output)', truncated: false, originalLength: output?.length || 0 };
    }
    const handle = `evt_${++this.counter}_${Date.now().toString(36)}`;
    const summary = output.slice(0, SUMMARY_MAX_CHARS);
    this.store.set(handle, { handle, toolName, fullOutput: output, timestamp: Date.now() });
    return {
      text: `${summary}\n... [${output.length - SUMMARY_MAX_CHARS} more chars — recall_observation(${handle})]`,
      handle, truncated: true, originalLength: output.length,
    };
  }
  recall(handle: string): string | null { return this.store.get(handle)?.fullOutput ?? null; }
  cleanOld(maxAgeMinutes = 30): number {
    const cutoff = Date.now() - maxAgeMinutes * 60_000; let removed = 0;
    for (const [h, s] of this.store) { if (s.timestamp < cutoff) { this.store.delete(h); removed++; } }
    return removed;
  }
  getStats(): { totalStored: number; totalCharsSaved: number } {
    let saved = 0; for (const [, s] of this.store) saved += s.fullOutput.length - SUMMARY_MAX_CHARS;
    return { totalStored: this.store.size, totalCharsSaved: Math.max(0, saved) };
  }
}

// ─── verifyToolResult (Ryan — FULL) ─────────────────────

interface VerifyResult { passed: boolean; reason: string; }

function verifyToolResult(toolName: string, params: Record<string, unknown>): VerifyResult | null {
  switch (toolName) {
    case 'write_file': case 'write': return verifyWriteFile(params);
    case 'edit_file': case 'edit': return verifyEditFile(params);
    case 'bash': return verifyBashCommand(params);
    default: return null;
  }
}

function verifyWriteFile(params: Record<string, unknown>): VerifyResult | null {
  const path = (params.path || params.file) as string | undefined;
  if (!path) return { passed: false, reason: 'No file path specified' };
  const content = params.content as string | undefined;
  if (content === undefined) return { passed: false, reason: 'No content provided' };
  if (typeof content !== 'string') return { passed: false, reason: 'Content must be a string' };
  if (content.length === 0) return { passed: false, reason: 'Content is empty' };
  return { passed: true, reason: 'Parameters valid' };
}

function verifyEditFile(params: Record<string, unknown>): VerifyResult | null {
  const path = (params.path || params.file) as string | undefined;
  const oldText = (params.old_string || params.find || params.oldText) as string | undefined;
  const newText = (params.new_string || params.replace || params.newText) as string | undefined;
  if (!path) return { passed: false, reason: 'No file path specified' };
  if (!oldText) return { passed: false, reason: 'No old_string/find specified' };
  if (oldText.length < 3) return { passed: false, reason: 'old_string too short' };
  if (newText !== undefined && newText === oldText) return { passed: false, reason: 'new_string identical to old_string' };
  return { passed: true, reason: 'Parameters valid' };
}

function verifyBashCommand(params: Record<string, unknown>): VerifyResult | null {
  const command = (params.command || params.cmd) as string || '';
  if (!command) return null;
  const sq = (command.match(/'/g) || []).length;
  if (sq % 2 !== 0) return { passed: false, reason: 'Unbalanced single quotes' };
  const dq = (command.match(/"/g) || []).length;
  if (dq % 2 !== 0) return { passed: false, reason: 'Unbalanced double quotes' };
  if (/'[^']*"[^']*'/.test(command)) return { passed: false, reason: 'Mixed nested quotes' };
  return null;
}

// ─── fixBashCommand (Ryan) ──────────────────────────────

function fixBashCommand(command: string, errorMessage: string): string | null {
  if (/unterminated|unexpected EOF|end of file/i.test(errorMessage)) return fixUnterminatedQuote(command);
  if (/syntax error/i.test(errorMessage)) return fixNestedQuotes(command);
  if (/No such file|not found|Permission denied/i.test(errorMessage)) return null;
  if (command.length > 0 && !command.startsWith('bash -c')) return `bash -c '${command.replace(/'/g, "'\\''")}'`;
  return null;
}

function fixUnterminatedQuote(c: string): string | null {
  const so = countUnescaped(c, "'"), d = countUnescaped(c, '"');
  if (so % 2 !== 0 && so > d) return c + "'";
  if (d % 2 !== 0 && d > so) return c + '"';
  const ls = c.lastIndexOf("'"), ld = c.lastIndexOf('"');
  if (ls > ld && so % 2 !== 0) return c.slice(0, ls) + c.slice(ls + 1);
  if (ld > ls && d % 2 !== 0) return c.slice(0, ld) + c.slice(ld + 1);
  return null;
}

function fixNestedQuotes(c: string): string | null {
  const fixed = c.replace(/'([^']*)'([^']*)'([^']*)'/g, m => m.replace(/'/g, "'\\''"));
  return fixed !== c ? fixed : c.replace(/['"]/g, '\\$&');
}

function countUnescaped(s: string, ch: string): number {
  let n = 0; for (let i = 0; i < s.length; i++) if (s[i] === ch && (i === 0 || s[i - 1] !== '\\')) n++; return n;
}

// ═══════════════════════════════════════════════════════════════════
// CONSTANTE
// ═══════════════════════════════════════════════════════════════════

const DEFAULT_MAX_TURNS = 50;
const DEFAULT_MAX_OUTPUT_TOKENS = 4096;
const DEFAULT_ESCALATED_MAX_OUTPUT_TOKENS = 64_000;
const MAX_TOOL_OUTPUT_CHARS = 50_000;
const MAX_RECOVERY_ATTEMPTS = 3;
const MAX_RETRY_ATTEMPTS = 3;
const RETRY_BASE_DELAY_MS = 1000;
const DEFAULT_CHARS_PER_TOKEN = 3.5;
const DEFAULT_KEEP_RECENT_TOKENS = 20_000;
const DEFAULT_RESERVE_TOKENS = 16_384;
const DEFAULT_TOOL_TOP_K = 12;
const MAX_PENDING_DRAIN = 5;
const MAX_WAIT_SECONDS = 3;
/** v7: max_output_tokens recovery attempts */
const MAX_OUTPUT_TOKENS_RECOVERY = 3;
/** v7: turn budget default */
const DEFAULT_TURN_TOKEN_LIMIT = 128_000;

const CONTEXT_OVERFLOW_PATTERNS = [
  /context.*(?:length|too long|exceed|window|limit)/i,
  /prompt.*(?:too long|exceed)/i,
  /maximum.*(?:context|token)/i,
  /reduce.*(?:length|size|context)/i,
];

const TRANSIENT_ERROR_PATTERNS = [
  /rate.?limit/i, /too many requests/i, /overloaded/i,
  /internal server error/i, /server error/i, /bad gateway/i,
  /gateway time-?out/i, /service unavailable/i,
  /ECONNRESET/i, /ECONNREFUSED/i, /ETIMEDOUT/i, /EPIPE/i,
  /EAI_AGAIN/i, /ENOTFOUND/i, /fetch failed/i, /socket hang up/i,
  /premature close/i, /network error/i, /connection error/i, /timed? ?out/i,
];

const INTENT_PATTERNS: Array<{ intent: string; patterns: RegExp[] }> = [
  { intent: 'research', patterns: [/explain|how does|what is|describe|understand|document|overview/i] },
  { intent: 'implement', patterns: [/implement|add |create |build |write |generate|make /i] },
  { intent: 'fix', patterns: [/fix |bug|error|broken|issue|not working|crash/i] },
  { intent: 'investigate', patterns: [/look into|check |investigate|find |search|locate/i] },
  { intent: 'refactor', patterns: [/refactor|improve|clean up|optimize|restructure/i] },
];

const FINAL_ANSWER_TOOL_DEF: ToolDefinition = {
  name: 'final_answer',
  description: 'Call when the task is complete.',
  readOnly: true,
  parameters: {
    type: 'object',
    properties: { answer: { type: 'string', description: 'Final answer.' } },
    required: ['answer'],
  },
};

// ═══════════════════════════════════════════════════════════════════
// HELPERS
// ═══════════════════════════════════════════════════════════════════

function genId(): string {
  return `${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function createTokenEstimator(charsPerToken: number) {
  return {
    estimateText(text: string): number {
      const words = text.split(/\s+/);
      let tokens = 0;
      for (const word of words) tokens += Math.max(1, Math.ceil(word.length / charsPerToken));
      return tokens || 1;
    },
    estimateMessage(msg: Message): number {
      let total = 4;
      if (msg.content) total += this.estimateText(msg.content);
      if (msg.tool_calls) {
        for (const tc of msg.tool_calls) {
          total += this.estimateText(tc.name);
          total += this.estimateText(JSON.stringify(tc.arguments));
        }
      }
      if (msg.tool_call_id) total += this.estimateText(msg.tool_call_id);
      if (msg.name) total += this.estimateText(msg.name);
      return total;
    },
    estimateMessages(messages: Message[]): number {
      let total = 0;
      for (const msg of messages) total += this.estimateMessage(msg);
      return total;
    },
  };
}

function cancelableSleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve(); return; }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); resolve(); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

function createEntry(
  type: MessageEntry['type'], parentId: string,
  message?: Message, extra?: Partial<MessageEntry>,
): MessageEntry {
  return { id: genId(), parentId, type, timestamp: Date.now(), ...(message ? { message } : {}), ...extra };
}

function entriesToMessages(entries: MessageEntry[]): Message[] {
  const messages: Message[] = [];
  for (const entry of entries) {
    if ((entry.type === 'compaction' || entry.type === 'micro_compact') && entry.summary) {
      if (messages.length > 0 && messages[0].role === 'system') {
        messages[0] = { ...messages[0], content: `${messages[0].content}\n\n[Compacted context]:\n${entry.summary}` };
      }
    } else if (entry.message) {
      messages.push(entry.message);
    }
  }
  return messages;
}

function getCumulativeFileOps(entries: MessageEntry[]): { readFiles: string[]; modifiedFiles: string[] } {
  const readFiles = new Set<string>();
  const modifiedFiles = new Set<string>();
  for (const entry of entries) {
    if (entry.fileOps) {
      for (const f of entry.fileOps.readFiles) readFiles.add(f);
      for (const f of entry.fileOps.modifiedFiles) modifiedFiles.add(f);
    }
  }
  return { readFiles: [...readFiles], modifiedFiles: [...modifiedFiles] };
}

function extractFileOpsFromMessages(messages: Message[]): { readFiles: string[]; modifiedFiles: string[] } {
  const readFiles = new Set<string>();
  const modifiedFiles = new Set<string>();
  for (const msg of messages) {
    if (msg.role === 'assistant' && msg.tool_calls) {
      for (const tc of msg.tool_calls) {
        const path = (tc.arguments.path || tc.arguments.filePath) as string | undefined;
        if (!path) continue;
        if (tc.name === 'read' || tc.name === 'read_file' || tc.name === 'grep') readFiles.add(path);
        else if (tc.name === 'write' || tc.name === 'write_file' || tc.name === 'edit' || tc.name === 'edit_file') { modifiedFiles.add(path); readFiles.add(path); }
      }
    }
  }
  return { readFiles: [...readFiles], modifiedFiles: [...modifiedFiles] };
}

function classifyIntent(userMessage: string): { intent: string; confidence: number } {
  const lower = userMessage.toLowerCase();
  for (const { intent, patterns } of INTENT_PATTERNS) {
    for (const p of patterns) if (p.test(lower)) return { intent, confidence: 0.7 };
  }
  return { intent: 'general', confidence: 0.3 };
}

/** v7: extrage tokeni reali din API usage */
function getRealTokens(usage?: CallModelResult['usage'], rawUsage?: CallModelResult['rawUsage']): { input: number; output: number } {
  if (rawUsage && rawUsage.input_tokens > 0) {
    return { input: rawUsage.input_tokens, output: rawUsage.output_tokens };
  }
  return { input: usage?.promptTokens ?? 0, output: usage?.completionTokens ?? 0 };
}

// ═══════════════════════════════════════════════════════════════════
// DEFAULT STRATEGIES
// ═══════════════════════════════════════════════════════════════════

// ─── Recovery Strategy (cu max_output_tokens detection) ─

function defaultRecoveryStrategy(): RecoveryStrategy {
  return {
    classifyError(err: unknown, _modelContextWindow: number): RecoveryAction {
      const e = err as Record<string, unknown> | undefined;
      const status = e?.status as number | undefined;
      const message = String(e?.message || '');
      if (status === 413) return { classification: 'overflow', isContextOverflow: true };
      if (CONTEXT_OVERFLOW_PATTERNS.some((p) => p.test(message))) return { classification: 'overflow', isContextOverflow: true };
      if (status === 429) return { classification: 'retryable', retryDelayMs: 5000 };
      if (status && status >= 500 && status < 600) return { classification: 'retryable', retryDelayMs: 2000 };
      if (TRANSIENT_ERROR_PATTERNS.some((p) => p.test(message))) return { classification: 'retryable', retryDelayMs: 1000 };
      if (status === 401 || status === 403) return { classification: 'fatal' };
      return { classification: 'retryable', retryDelayMs: 1000 };
    },
    isRetryableAssistantError(message: Message & { errorMessage?: string }): boolean {
      const msg = message.errorMessage || message.content || '';
      if (CONTEXT_OVERFLOW_PATTERNS.some((p) => p.test(msg))) return false;
      return TRANSIENT_ERROR_PATTERNS.some((p) => p.test(msg));
    },
    isMaxOutputTokensError(message: string): boolean {
      return /max(?:imum)?\s*(?:output|completion)?\s*tokens?(?:\s*limit|\s*exceeded|\s*reached)/i.test(message)
        || /output length/i.test(message)
        || /token limit/i.test(message);
    },
    isOverflowMessage(messageContent: string): boolean {
      return CONTEXT_OVERFLOW_PATTERNS.some((p) => p.test(messageContent));
    },
  };
}

// ─── Permission Gate ────────────────────────────────────

function defaultPermissionGate(): PermissionGate {
  const DANGEROUS = [/rm\s+-rf\b/i, /curl\s+.*\|\s*(?:ba)?sh\b/i, /wget\s+.*\|\s*(?:ba)?sh\b/i, />\s*\/dev\//i, /mkfs\./i, /dd\s+if=/i, /sudo\b/i, /:\(\)\s*\{/i, /chmod\s+777\b/i, /chmod\s+-R\s+777\b/i];
  const ALLOWED_DIRS = ['/home', '/tmp', '/var/tmp'];
  return {
    async check(tc, _ctx) {
      if (tc.name !== 'bash') return { allowed: true };
      const cmd = String(tc.arguments.command || '');
      for (const p of DANGEROUS) if (p.test(cmd)) return { allowed: false, reason: `Blocked: ${p.source}` };
      const writeMatches = cmd.match(/(?:>\s*|>>\s*|tee\s+)([^\s;|&]+)/g);
      if (writeMatches) {
        for (const m of writeMatches) {
          const path = m.replace(/^[>]+\s*/, '').replace(/^tee\s+/, '').trim();
          if (path.startsWith('/') && !ALLOWED_DIRS.some(d => path.startsWith(d))) return { allowed: false, reason: `Write outside allowed: ${path}` };
        }
      }
      return { allowed: true };
    },
  };
}

// ─── Compaction Strategy (FULL v3) ──────────────────────

function defaultCompactionStrategy(
  keepRecentTokens = DEFAULT_KEEP_RECENT_TOKENS,
  reserveTokens = DEFAULT_RESERVE_TOKENS,
): CompactionStrategy {
  const settings: CompactionSettings = { keepRecentTokens, reserveTokens };
  return {
    settings,
    shouldCompact(contextTokens: number, contextWindow: number): boolean {
      if (contextWindow <= 0) return false;
      return contextTokens > contextWindow - reserveTokens;
    },
    prepare(entries: MessageEntry[]): CompactionPreparation | undefined {
      if (entries.length > 0 && entries[entries.length - 1].type === 'compaction') return undefined;
      let prevCompactionIndex = -1; let previousSummary: string | undefined; let boundaryStart = 0;
      for (let i = entries.length - 1; i >= 0; i--) { if (entries[i].type === 'compaction') { prevCompactionIndex = i; break; } }
      if (prevCompactionIndex >= 0) {
        previousSummary = entries[prevCompactionIndex].summary;
        const firstKeptIdx = entries.findIndex(e => e.id === entries[prevCompactionIndex].firstKeptEntryId);
        boundaryStart = firstKeptIdx >= 0 ? firstKeptIdx : prevCompactionIndex + 1;
      }
      const estimator = createTokenEstimator(DEFAULT_CHARS_PER_TOKEN);
      let tokensBefore = 0;
      for (let i = boundaryStart; i < entries.length; i++) { const m = entries[i].message; if (m) tokensBefore += estimator.estimateMessage(m); }
      const boundaryEnd = entries.length; let cutIndex = boundaryEnd; let accumulatedTokens = 0; let turnStartIndex = -1; let isSplitTurn = false;
      for (let i = boundaryEnd - 1; i >= boundaryStart; i--) {
        const m = entries[i].message; if (m) accumulatedTokens += estimator.estimateMessage(m);
        if (accumulatedTokens >= keepRecentTokens) { cutIndex = i; break; }
        if (entries[i].message?.role === 'user' && i > boundaryStart) turnStartIndex = i;
      }
      while (cutIndex < boundaryEnd && entries[cutIndex]?.message?.role === 'tool') cutIndex++;
      if (cutIndex > boundaryStart) {
        const cutEntry = entries[cutIndex];
        if (!cutEntry.message?.role && cutEntry.message?.role !== 'user' && turnStartIndex !== -1 && turnStartIndex < cutIndex) isSplitTurn = true;
      }
      if (cutIndex <= boundaryStart) return undefined;
      const messagesToSummarize: Message[] = [];
      const historyEnd = isSplitTurn && turnStartIndex >= boundaryStart ? turnStartIndex : cutIndex;
      for (let i = boundaryStart; i < historyEnd; i++) { const m = entries[i].message; if (m) messagesToSummarize.push(m); }
      const turnPrefixMessages: Message[] = [];
      if (isSplitTurn && turnStartIndex >= boundaryStart) { for (let i = turnStartIndex; i < cutIndex; i++) { const m = entries[i].message; if (m) turnPrefixMessages.push(m); } }
      if (messagesToSummarize.length === 0 && turnPrefixMessages.length === 0) return undefined;
      const currentFileOps = extractFileOpsFromMessages(messagesToSummarize);
      const previousFileOps = prevCompactionIndex >= 0 ? (entries[prevCompactionIndex].fileOps || { readFiles: [], modifiedFiles: [] }) : { readFiles: [], modifiedFiles: [] };
      const fileOps = { readFiles: [...new Set([...previousFileOps.readFiles, ...currentFileOps.readFiles])], modifiedFiles: [...new Set([...previousFileOps.modifiedFiles, ...currentFileOps.modifiedFiles])] };
      return { firstKeptEntryId: entries[cutIndex].id, messagesToSummarize, turnPrefixMessages, isSplitTurn, tokensBefore, previousSummary, fileOps, settings };
    },
    async generateSummary(prep, summarizeFn): Promise<CompactionResult> {
      let summary: string;
      if (prep.isSplitTurn && prep.turnPrefixMessages.length > 0) {
        const historyResult = prep.messagesToSummarize.length > 0 ? await summarizeFn(prep.messagesToSummarize, prep.previousSummary) : 'No prior history.';
        const prefixPrompt = `This is the PREFIX of a turn that was too large to keep. Summarize: 1) User's original request, 2) Early progress.`;
        const llmMsgs: Message[] = [{ role: 'system', content: prefixPrompt }, ...prep.turnPrefixMessages.map(m => ({ ...m, content: m.role === 'tool' ? `[Tool result]: ${m.content?.slice(0, 2000)}` : m.content }))];
        const turnPrefixResult = await summarizeFn(llmMsgs);
        summary = `${historyResult}\n\n---\n**Turn Context (split turn):**\n\n${turnPrefixResult}`;
      } else {
        summary = await summarizeFn(prep.messagesToSummarize, prep.previousSummary);
      }
      const { readFiles, modifiedFiles } = prep.fileOps;
      if (readFiles.length > 0) summary += `\n\n<read-files>\n${readFiles.join('\n')}\n</read-files>`;
      if (modifiedFiles.length > 0) summary += `\n\n<modified-files>\n${modifiedFiles.join('\n')}\n</modified-files>`;
      return { summary, firstKeptEntryId: prep.firstKeptEntryId, tokensBefore: prep.tokensBefore, fileOps: prep.fileOps };
    },
  };
}

// ─── v7: Default Reactive Compaction ────────────────────

function defaultReactiveCompaction(): ReactiveCompactionStrategy {
  return {
    async tryCompact(messages, hasAttempted, summarizeFn): Promise<ReactiveCompactionResult | undefined> {
      if (hasAttempted) return undefined; // o singură încercare per tură
      if (messages.length < 4) return undefined; // nu are ce compacta
      // Păstrează system message + ultimele 2 perechi (user/assistant)
      const systemMsg = messages[0]?.role === 'system' ? [messages[0]] : [];
      const tailSize = Math.min(4, messages.length - systemMsg.length);
      const tail = messages.slice(-tailSize);
      const toSummarize = messages.slice(systemMsg.length, -tailSize);
      if (toSummarize.length === 0) return undefined;
      const summary = await summarizeFn(toSummarize);
      const newMessages = [
        ...systemMsg,
        { role: 'system' as const, content: `[Compacted history — ${toSummarize.length} messages summarized]:\n${summary}` },
        ...tail,
      ];
      return {
        messages: newMessages,
        summary,
        tokensBefore: toSummarize.reduce((acc, m) => acc + (m.content?.length ?? 0), 0),
        firstKeptEntryId: 'reactive_compact_boundary',
      };
    },
  };
}

// ─── Token Budget ───────────────────────────────────────

function createTokenBudget(limit: number, charsPerToken: number): TokenBudget {
  let used = 0;
  const estimator = createTokenEstimator(charsPerToken);
  return {
    get limit() { return limit; }, get used() { return used; }, get remaining() { return Math.max(0, limit - used); },
    get exhausted() { return used >= limit; },
    get warningLevel() { const p = used / limit; if (p >= 0.9) return 'critical'; if (p >= 0.7) return 'warning'; return 'normal'; },
    consume(input: number, output: number) { used += input + output; },
    estimate(text: string) { return estimator.estimateText(text); },
  };
}

/** v7: Turn-level budget */
function createTurnBudget(limit: number = DEFAULT_TURN_TOKEN_LIMIT): TurnBudget {
  let used = 0;
  return {
    get limit() { return limit; },
    get used() { return used; },
    get canContinue() { return used < limit; },
    consumeOutput(tokens: number) { used += tokens; },
    reset() { used = 0; },
  };
}

// ─── Default Tool Selector ──────────────────────────────

function defaultToolSelector(): ToolSelector {
  return {
    async selectTools(query, allTools, intent?, topK = DEFAULT_TOOL_TOP_K) {
      const lower = query.toLowerCase();
      const intentBoosts: Record<string, string[]> = {
        research: ['read', 'read_file', 'grep', 'web_search', 'web_fetch', 'glob'],
        implement: ['write', 'write_file', 'edit', 'edit_file', 'bash', 'read'],
        fix: ['read', 'read_file', 'grep', 'edit', 'edit_file', 'bash', 'ls'],
        investigate: ['read', 'read_file', 'grep', 'glob', 'ls', 'web_search'],
        refactor: ['read', 'read_file', 'grep', 'edit', 'edit_file', 'bash'],
      };
      const boostSet = new Set(intent ? intentBoosts[intent] || [] : []);
      const scored = allTools.map(t => {
        let score = 0;
        const desc = (t.name + ' ' + t.description).toLowerCase();
        for (const word of lower.split(/\s+/)) if (desc.includes(word)) score += 1;
        if (boostSet.has(t.name)) score += 2;
        return { tool: t, score };
      });
      scored.sort((a, b) => b.score - a.score);
      return scored.slice(0, topK).filter(s => s.score > 0).map(s => s.tool);
    },
    alwaysAvailable() { return []; },
  };
}

// ─── Default Pending Queue ──────────────────────────────

function defaultPendingQueue(): PendingQueue {
  const queues = new Map<string, string[]>();
  return {
    enqueue(k: string, m: string) { const a = queues.get(k) || []; a.push(m); queues.set(k, a); },
    drain(k: string, max = MAX_PENDING_DRAIN): string[] { const a = queues.get(k) || [], items = a.splice(0, max); if (a.length === 0) queues.delete(k); return items; },
    hasPending(k: string): boolean { return (queues.get(k)?.length || 0) > 0; },
  };
}

// ═══════════════════════════════════════════════════════════════════
// SOTA AGENT LOOP v7 — MAIN
// ═══════════════════════════════════════════════════════════════════

export async function runSotaLoop(deps: LoopDeps, userMessage: string): Promise<LoopResult> {
  if (!deps.models || deps.models.length === 0) {
    throw new Error('LoopDeps.models must contain at least one ModelEntry');
  }

  const traceId = deps.traceId || genId();
  const maxTurns = deps.maxTurns || DEFAULT_MAX_TURNS;
  const maxOutputTokens = deps.maxOutputTokens || DEFAULT_MAX_OUTPUT_TOKENS;
  const escalatedMaxTokens = deps.escalatedMaxOutputTokens || DEFAULT_ESCALATED_MAX_OUTPUT_TOKENS;
  const recovery = deps.recovery || defaultRecoveryStrategy();
  const permissionGate = deps.permissionGate || defaultPermissionGate();
  const toolSelector = deps.toolSelector || defaultToolSelector();
  const pendingQueue = deps.pendingQueue || defaultPendingQueue();
  const reactiveCompaction = deps.reactiveCompaction || defaultReactiveCompaction();
  const bus = deps.bus;

  let modelIndex = 0;
  const charsPerToken = deps.models[modelIndex].charsPerToken;
  const budget = deps.budget || createTokenBudget(deps.models[modelIndex].maxContextTokens, charsPerToken);
  const turnBudget = deps.turnBudget || createTurnBudget();
  const estimator = createTokenEstimator(charsPerToken);
  const compaction = deps.compaction || defaultCompactionStrategy();

  const toolCtx: ToolExecuteContext = {
    cwd: deps.cwd,
    signal: deps.abortSignal || new AbortController().signal,
    env: deps.env || {}, // v8: env doar injectat prin deps — bucla nu atinge `process`
  };

  // ─── Memory injection ─────────────────────────────
  bus.emit({ type: 'context:inject', userMessage });
  let systemPrompt = deps.systemPrompt || 'You are a helpful AI assistant.';
  if (deps.memoryRetriever) {
    const context = await deps.memoryRetriever.retrieve(userMessage);
    if (context) {
      systemPrompt = `${systemPrompt}\n\n<relevant_context>\n${context}\n</relevant_context>`;
      bus.emit({ type: 'context:injected', contextLength: context.length });
    }
  }

  // ─── Inițializare stare ───────────────────────────
  const rootId = genId();
  let entries: MessageEntry[] = deps.session?.entries
    ? [...deps.session.entries]
    : [createEntry('system', rootId, { role: 'system', content: systemPrompt })];

  entries.push(createEntry('message', entries[entries.length - 1].id, { role: 'user', content: userMessage }));

  let turnIndex = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  /** v7: tokeni reali din API */
  let totalRealInputTokens = 0;
  let totalRealOutputTokens = 0;
  const allToolResults: ToolResult[] = [];
  const resultSink = new ToolResultSink();
  let finalResult: LoopResult | null = null;

  bus.emit({ type: 'session:before_start', sessionId: deps.session?.id || traceId });

  // ═══════════════════════════════════════════════════════
  // MULTI-TURN LOOP
  // ═══════════════════════════════════════════════════════
  while (turnIndex < maxTurns && !finalResult) {
    if (deps.abortSignal?.aborted) {
      finalResult = makeResult(traceId, turnIndex, 'aborted', '', allToolResults, totalInputTokens + totalOutputTokens, false, getCumulativeFileOps(entries), [], resultSink.getStats(), { input: totalRealInputTokens, output: totalRealOutputTokens });
      break;
    }
    if (budget.exhausted) {
      bus.emit({ type: 'budget:exhausted' });
      finalResult = makeResult(traceId, turnIndex, 'budget_exhausted', '', allToolResults, totalInputTokens + totalOutputTokens, true, getCumulativeFileOps(entries), [], resultSink.getStats(), { input: totalRealInputTokens, output: totalRealOutputTokens });
      break;
    }
    if (budget.warningLevel !== 'normal') {
      bus.emit({ type: 'budget:warning', usedPercent: (budget.used / budget.limit) * 100 });
    }

    turnIndex++;
    turnBudget.reset();
    bus.emit({ type: 'turn:before_start', turnIndex });

    const toolBuf = new ToolStreamBuffer();

    const ctx: TurnContext = {
      msg: userMessage, sessionKey: deps.session?.id || traceId, state: TurnState.RESTORE,
      turnId: `${traceId}_${turnIndex}`, turnIndex,
      entries: [...entries], messages: [], brain: { evaluation: '', memory: '', nextGoal: '' },
      systemPrompt, modelIndex, selectedTools: [], toolResults: [],
      finalText: '', stopReason: 'no_tool_calls', done: false,
      pendingMessages: [], hadInjections: false, trace: [],
      retryAttempt: 0, overflowRecoveryAttempted: false, willRetry: false,
      toolBuf, resultSink, detectedTools: [], totalWaitTime: 0,
      // v7 state
      turnTokensUsed: 0, maxOutputTokensRecoveryCount: 0,
      reactiveCompactAttempted: false, escalatedMaxTokens: false,
      microCompactedToolIds: [], preservedToolResults: new Set(),
      lastFinishReason: '',
      usageTotals: { promptTokens: 0, completionTokens: 0, realInput: 0, realOutput: 0, modelCalls: 0 },
      slowPathTriggered: false,
    };

    // ═════════════════════════════════════════════════════
    // STATE MACHINE
    // ═════════════════════════════════════════════════════
    while (ctx.state !== TurnState.DONE) {
      const t0 = performance.now();
      let event: string;
      try {
        event = await runState(ctx, deps, compaction, recovery, estimator, budget, turnBudget, toolSelector, pendingQueue, permissionGate, reactiveCompaction, toolCtx, maxOutputTokens, escalatedMaxTokens, bus, maxTurns);
      } catch (err) {
        const duration = performance.now() - t0;
        ctx.trace.push({ state: ctx.state, startedAt: t0, durationMs: duration, event: '', error: String(err) });
        bus.emit({ type: 'turn:state_error', state: ctx.state, error: String(err) });
        // v7: stop failure hook
        if (deps.onStopFailure) { await deps.onStopFailure(String(err), ctx).catch(() => {}); }
        throw err;
      }
      const duration = performance.now() - t0;
      ctx.trace.push({ state: ctx.state, startedAt: t0, durationMs: duration, event });
      const nextState = TURN_TRANSITIONS[ctx.state]?.[event];
      if (!nextState) throw new Error(`No transition from ${ctx.state} on event "${event}"`);
      bus.emit({ type: 'turn:state_transition', from: ctx.state, to: nextState, event, durationMs: duration });
      ctx.state = nextState;
    }

    entries = ctx.entries;
    modelIndex = ctx.modelIndex;
    allToolResults.push(...ctx.toolResults);

    // v8: totaluri cumulate pe toate apelurile din RUN.
    // budget.consume s-a făcut deja per apel în RUN — nu se repetă aici (v7 dubla ultimul apel).
    totalInputTokens += ctx.usageTotals.promptTokens;
    totalOutputTokens += ctx.usageTotals.completionTokens;
    totalRealInputTokens += ctx.usageTotals.realInput;
    totalRealOutputTokens += ctx.usageTotals.realOutput;

    if (deps.session) {
      deps.session.entries = [...entries];
      deps.session.save().catch(err => bus.emit({ type: 'checkpoint:save_failed', id: `${deps.session!.id}_turn${turnIndex}`, error: String(err) }));
    }

    bus.emit({ type: 'turn:after_end', turnIndex, done: ctx.done, willRetry: ctx.willRetry });

    if (ctx.done) {
      finalResult = makeResult(traceId, turnIndex, ctx.stopReason, ctx.finalText, allToolResults, totalInputTokens + totalOutputTokens, budget.exhausted, getCumulativeFileOps(entries), ctx.trace, resultSink.getStats(), { input: totalRealInputTokens, output: totalRealOutputTokens }, ctx.selfAssessment);
      // v7: stop success hook
      if (deps.onStopSuccess) { await deps.onStopSuccess(finalResult).catch(() => {}); }
    }
  }

  if (!finalResult) {
    finalResult = makeResult(traceId, turnIndex, 'max_turns', '(max turns reached)', allToolResults, totalInputTokens + totalOutputTokens, budget.exhausted, getCumulativeFileOps(entries), [], resultSink.getStats(), { input: totalRealInputTokens, output: totalRealOutputTokens });
  }

  if (deps.session) {
    deps.session.entries = entries;
    deps.session.metadata = { ...deps.session.metadata, lastTurnCount: turnIndex, lastTraceId: traceId, totalInputTokens, totalOutputTokens, stopReason: finalResult.stopReason };
    deps.session.save().catch(() => {});
  }

  bus.emit({ type: 'session:after_end', sessionId: deps.session?.id || traceId, totalTurns: turnIndex });
  return finalResult;
}

// ═══════════════════════════════════════════════════════════════════
// STATE HANDLERS
// ═══════════════════════════════════════════════════════════════════

async function runState(
  ctx: TurnContext, deps: LoopDeps,
  compaction: CompactionStrategy, recovery: RecoveryStrategy,
  estimator: ReturnType<typeof createTokenEstimator>, budget: TokenBudget,
  turnBudget: TurnBudget, toolSelector: ToolSelector,
  pendingQueue: PendingQueue, permissionGate: PermissionGate,
  reactiveCompaction: ReactiveCompactionStrategy,
  toolCtx: ToolExecuteContext, maxOutputTokens: number,
  escalatedMaxTokens: number, bus: EventBus, maxTurns: number,
): Promise<string> {
  switch (ctx.state) {
    case TurnState.RESTORE: return await stateRestore(ctx, deps, bus);
    case TurnState.COMPACT: return await stateCompact(ctx, deps, compaction, estimator, bus);
    case TurnState.CLASSIFY: return await stateClassify(ctx, deps, bus);
    case TurnState.BUILD: return await stateBuild(ctx, deps, toolSelector, estimator, bus);
    case TurnState.RUN: return await stateRunV7(ctx, deps, compaction, recovery, estimator, budget, turnBudget, permissionGate, reactiveCompaction, toolCtx, maxOutputTokens, escalatedMaxTokens, bus, maxTurns, pendingQueue);
    case TurnState.SAVE: return await stateSave(ctx, deps, bus);
    case TurnState.SELF: return await stateSelf(ctx, deps, bus);
    case TurnState.RESPOND: return stateRespond(ctx, bus);
    default: return 'ok';
  }
}

async function stateRestore(ctx: TurnContext, deps: LoopDeps, bus: EventBus): Promise<string> {
  if (!deps.session) return 'ok';
  const cp = deps.session.metadata?.['runtime_checkpoint'] as Record<string, unknown> | undefined;
  if (cp) {
    const pt = (cp.pending_tool_calls as Array<Record<string, unknown>>) || [];
    for (const p of pt) {
      ctx.entries.push(createEntry('message', ctx.entries[ctx.entries.length - 1].id, { role: 'tool', tool_call_id: (p.id as string) || 'unknown', name: ((p.function as Record<string, string>)?.name) || 'tool', content: 'Error: Task interrupted.' }));
    }
    delete deps.session.metadata['runtime_checkpoint'];
    bus.emit({ type: 'checkpoint:restore', id: `${deps.session.id}_checkpoint`, restoredToolCount: pt.length });
  }
  return 'ok';
}

async function stateCompact(ctx: TurnContext, deps: LoopDeps, compaction: CompactionStrategy, estimator: ReturnType<typeof createTokenEstimator>, bus: EventBus): Promise<string> {
  const cm = deps.models[ctx.modelIndex];
  const contextTokens = estimator.estimateMessages(entriesToMessages(ctx.entries));
  if (!compaction.shouldCompact(contextTokens, cm.maxContextTokens)) {
    bus.emit({ type: 'compaction:skipped', reason: 'budget_sufficient' });
    return 'skipped';
  }
  const prep = compaction.prepare(ctx.entries);
  if (!prep) { bus.emit({ type: 'compaction:skipped', reason: 'nothing_to_compact' }); return 'skipped'; }
  bus.emit({ type: 'compaction:prepared', savedTokens: prep.tokensBefore, isSplitTurn: prep.isSplitTurn });
  const summarizeFn = async (msgs: Message[], prevSummary?: string): Promise<string> => {
    const serialized = msgs.map(m => `[${m.role.toUpperCase()}]: ${m.content?.slice(0, 3000) || ''}`).join('\n\n');
    const sm: Message[] = [{ role: 'system', content: 'Summarize this AI agent conversation.' }];
    if (prevSummary) sm.push({ role: 'user', content: `<previous-summary>\n${prevSummary}\n</previous-summary>\n\n<new>\n${serialized}\n</new>` });
    else sm.push({ role: 'user', content: `<conversation>\n${serialized}\n</conversation>` });
    const r = await cm.callModel(sm, { tools: [], signal: deps.abortSignal || new AbortController().signal, maxTokens: 4096, callbacks: { onToken: () => {}, onReasoning: () => {}, onToolCallBegin: () => {}, onToolCallDelta: () => {} } });
    return r.text;
  };
  const result = await compaction.generateSummary(prep, summarizeFn);
  const ce = createEntry('compaction', ctx.entries[0].id, undefined, { summary: result.summary, firstKeptEntryId: result.firstKeptEntryId, tokensBefore: result.tokensBefore, fileOps: result.fileOps });
  const ki = ctx.entries.findIndex(e => e.id === result.firstKeptEntryId);
  ctx.entries = ki >= 0 ? [ctx.entries[0], ce, ...ctx.entries.slice(ki)] : [...ctx.entries, ce];
  bus.emit({ type: 'compaction:applied', firstKeptEntryId: result.firstKeptEntryId, tokensBefore: result.tokensBefore, willRetry: ctx.willRetry });
  return 'ok';
}

async function stateClassify(ctx: TurnContext, deps: LoopDeps, bus: EventBus): Promise<string> {
  if (deps.onBeforeClassify) await deps.onBeforeClassify(ctx);
  const { intent, confidence } = classifyIntent(ctx.msg);
  ctx.brain.intent = intent;
  ctx.brain.nextGoal = intent === 'research' ? 'Understand and explain' : intent === 'implement' ? 'Implement' : intent === 'fix' ? 'Diagnose and fix' : intent === 'investigate' ? 'Investigate' : intent === 'refactor' ? 'Refactor' : 'Process request';
  bus.emit({ type: 'classify:intent', intent, confidence }); bus.emit({ type: 'brain:updated', brain: ctx.brain });
  if (deps.onAfterClassify) await deps.onAfterClassify(ctx);
  return 'ok';
}

async function stateBuild(ctx: TurnContext, deps: LoopDeps, toolSelector: ToolSelector, estimator: ReturnType<typeof createTokenEstimator>, bus: EventBus): Promise<string> {
  if (deps.onBeforeBuild) await deps.onBeforeBuild(ctx);
  const allTools = deps.toolRegistry.list();
  let tools = await toolSelector.selectTools(ctx.msg, allTools, ctx.brain.intent);
  const always = toolSelector.alwaysAvailable();
  for (const t of always) { if (!tools.find(x => x.name === t.name)) tools.push(t); }
  if (!tools.find(t => t.name === 'final_answer')) tools = [...tools, { ...FINAL_ANSWER_TOOL_DEF }];
  ctx.selectedTools = tools;
  bus.emit({ type: 'tools:selected', count: tools.length, method: 'rag', query: ctx.msg.slice(0, 100) });
  ctx.messages = [ctx.entries[0].message!, ...ctx.entries.slice(1).filter(e => e.message).map(e => e.message!)];
  if (deps.onAfterBuild) await deps.onAfterBuild(ctx);
  return 'ok';
}

// ═══════════════════════════════════════════════════════════════════
// STATE RUN v7 — cu reactive compaction, max_tokens recovery,
//               turn budget, real token tracking, post-sampling hooks
// ═══════════════════════════════════════════════════════════════════

async function stateRunV7(
  ctx: TurnContext, deps: LoopDeps,
  compaction: CompactionStrategy, recovery: RecoveryStrategy,
  estimator: ReturnType<typeof createTokenEstimator>, budget: TokenBudget,
  turnBudget: TurnBudget, permissionGate: PermissionGate,
  reactiveCompaction: ReactiveCompactionStrategy,
  toolCtx: ToolExecuteContext, maxOutputTokens: number,
  escalatedMaxTokens: number, bus: EventBus, maxTurns: number,
  pendingQueue: PendingQueue,
): Promise<string> {
  let localTurns = 0;
  let done = false;

  // v7: effective max tokens — poate fi escalat
  let effectiveMaxTokens = maxOutputTokens;

  while (!done && localTurns < maxTurns) {
    localTurns++;

    // ─── Mid-turn injection ──────────────────────────
    if (pendingQueue.hasPending(ctx.sessionKey)) {
      const pending = pendingQueue.drain(ctx.sessionKey);
      for (const msg of pending) {
        ctx.messages.push({ role: 'user', content: msg });
        ctx.entries.push(createEntry('message', ctx.entries[ctx.entries.length - 1].id, { role: 'user', content: msg }));
      }
      ctx.hadInjections = true;
      bus.emit({ type: 'injection:received', sessionKey: ctx.sessionKey, messageCount: pending.length });
    }

    // Budget gate
    if (budget.exhausted) { ctx.done = true; ctx.stopReason = 'budget_exhausted'; break; }
    if (!turnBudget.canContinue) {
      bus.emit({ type: 'turn_budget:exhausted', used: turnBudget.used, limit: turnBudget.limit });
      ctx.done = true; ctx.stopReason = 'budget_exhausted'; break;
    }

    // v7: micro-compaction — elimină tool results vechi care nu mai sunt relevante
    if (localTurns > 1 && ctx.messages.length > 10) {
      const microResult = applyMicroCompaction(ctx);
      if (microResult.removed > 0) {
        bus.emit({ type: 'micro_compact:applied', removedToolCount: microResult.removed, savedTokens: microResult.savedTokens });
      }
    }

    // Tool selection
    let tools = ctx.selectedTools;
    if (tools.length === 0) {
      const allTools = deps.toolRegistry.list();
      tools = await (deps.toolSelector || defaultToolSelector()).selectTools(ctx.msg, allTools, ctx.brain.intent);
      const always = (deps.toolSelector || defaultToolSelector()).alwaysAvailable();
      for (const t of always) { if (!tools.find(x => x.name === t.name)) tools.push(t); }
      if (!tools.find(t => t.name === 'final_answer')) tools = [...tools, { ...FINAL_ANSWER_TOOL_DEF }];
    }

    // ═════════════════════════════════════════════════════
    // LLM CALL cu ToolStreamBuffer + real token tracking
    // ═════════════════════════════════════════════════════
    const currentModel = deps.models[ctx.modelIndex];
    bus.emit({ type: 'provider:before_call', modelName: currentModel.name, modelIndex: ctx.modelIndex });

    let modelResult: CallModelResult;
    let recoveryAttempt = 0;
    ctx.toolBuf.reset();
    ctx.detectedTools = [];

    while (true) {
      try {
        modelResult = await currentModel.callModel(ctx.messages, {
          tools, signal: deps.abortSignal || new AbortController().signal,
          maxTokens: effectiveMaxTokens,
          callbacks: {
            onToken: (delta) => {
              ctx.toolBuf.feed(delta).forEach(m => {
                if (m.type === 'text') bus.emit({ type: 'provider:stream', event: { type: 'text_delta', delta: m.text } });
                else { ctx.detectedTools.push(m.call); bus.emit({ type: 'provider:stream', event: { type: 'stream:tool_detected', name: m.call.name, params: m.call.params } }); }
              });
            },
            onReasoning: (d) => bus.emit({ type: 'provider:stream', event: { type: 'reasoning_delta', delta: d } }),
            onToolCallBegin: (id, name) => bus.emit({ type: 'provider:stream', event: { type: 'tool_call_begin', id, name } }),
            onToolCallDelta: (id, args) => bus.emit({ type: 'provider:stream', event: { type: 'tool_call_delta', id, args } }),
          },
        });
        const remaining = ctx.toolBuf.flush();
        if (remaining) bus.emit({ type: 'provider:stream', event: { type: 'text_delta', delta: remaining } });
        break;
      } catch (err) {
        const action = recovery.classifyError(err, currentModel.maxContextTokens);
        recoveryAttempt++;

        if (action.classification === 'fatal') {
          bus.emit({ type: 'error:fatal', message: String(err) });
          ctx.stopReason = 'fatal_error';
          if (deps.onStopFailure) await deps.onStopFailure(String(err), ctx).catch(() => {});
          throw err;
        }

        bus.emit({ type: 'error:recoverable', message: String(err), attempt: recoveryAttempt, classification: action.classification });

        if (action.retryDelayMs) await cancelableSleep(action.retryDelayMs, deps.abortSignal);

        // v7: overflow → reactive compaction (nu doar recovery)
        if (action.classification === 'overflow' && !ctx.reactiveCompactAttempted) {
          const realTokens = getRealTokens(undefined, undefined);
          bus.emit({ type: 'reactive_compact:start', tokensBefore: realTokens.input });

          const summarizeFn = async (msgs: Message[], prevSummary?: string): Promise<string> => {
            const serialized = msgs.map(m => `[${m.role.toUpperCase()}]: ${m.content?.slice(0, 2000) || ''}`).join('\n\n');
            const sm: Message[] = [{ role: 'system', content: 'Summarize this conversation. Preserve decisions, code, errors.' }];
            if (prevSummary) sm.push({ role: 'user', content: `<previous>\n${prevSummary}\n</previous>\n\n<new>\n${serialized}\n</new>` });
            else sm.push({ role: 'user', content: `<conversation>\n${serialized}\n</conversation>` });
            const r = await currentModel.callModel(sm, { tools: [], signal: deps.abortSignal || new AbortController().signal, maxTokens: 4096, callbacks: { onToken: () => {}, onReasoning: () => {}, onToolCallBegin: () => {}, onToolCallDelta: () => {} } });
            return r.text;
          };

          const compacted = await reactiveCompaction.tryCompact(ctx.messages, ctx.reactiveCompactAttempted, summarizeFn);
          if (compacted) {
            ctx.messages = compacted.messages;
            ctx.reactiveCompactAttempted = true;
            bus.emit({ type: 'reactive_compact:applied', tokensBefore: compacted.tokensBefore, hasAttempted: true });
            continue; // retry același turn
          }
          bus.emit({ type: 'reactive_compact:skipped', reason: 'cannot_compact' });
          ctx.stopReason = 'reactive_compact_exhausted';
          throw err;
        }

        // Model fallback
        if (recoveryAttempt >= MAX_RECOVERY_ATTEMPTS) {
          ctx.modelIndex++;
          if (ctx.modelIndex < deps.models.length) {
            bus.emit({ type: 'provider:fallback', from: currentModel.name, to: deps.models[ctx.modelIndex].name, reason: String(err) });
            recoveryAttempt = 0; continue;
          }
          bus.emit({ type: 'error:fatal', message: String(err) });
          ctx.stopReason = 'fatal_error';
          if (deps.onStopFailure) await deps.onStopFailure(String(err), ctx).catch(() => {});
          throw err;
        }
      }
    }

    ctx.modelResult = modelResult;
    ctx.lastFinishReason = modelResult.finishReason;

    // v7: real token tracking
    const real = getRealTokens(modelResult.usage, modelResult.rawUsage);
    // v8: cumulează fiecare apel — modelResult se suprascrie, totalul nu
    ctx.usageTotals.promptTokens += modelResult.usage.promptTokens;
    ctx.usageTotals.completionTokens += modelResult.usage.completionTokens;
    ctx.usageTotals.realInput += real.input;
    ctx.usageTotals.realOutput += real.output;
    ctx.usageTotals.modelCalls++;
    budget.consume(modelResult.usage.promptTokens, modelResult.usage.completionTokens);
    turnBudget.consumeOutput(modelResult.usage.completionTokens);
    ctx.turnTokensUsed += modelResult.usage.totalTokens;

    bus.emit({
      type: 'provider:after_call',
      modelName: deps.models[ctx.modelIndex].name,
      usage: modelResult.usage,
      realTokens: { input: real.input, output: real.output },
    });

    // v7: post-sampling hooks
    if (deps.onPostSampling) {
      await deps.onPostSampling(ctx.messages, ctx).catch(() => {});
      bus.emit({ type: 'post_sampling:hook_run', hookCount: 1 });
    }

    // Merge native + detected tools
    const allCalls = [...modelResult.toolCalls];
    let detectedCounter = 0;
    for (const dt of ctx.detectedTools) {
      if (!allCalls.find(tc => tc.name === dt.name)) {
        detectedCounter++;
        allCalls.push({ id: `det_${dt.name}_${Date.now().toString(36)}_${detectedCounter}_${Math.random().toString(36).slice(2, 6)}`, name: dt.name, arguments: dt.params });
      }
    }

    // ═════════════════════════════════════════════════════
    // v7: MAX OUTPUT TOKENS RECOVERY
    // ═════════════════════════════════════════════════════
    const isMaxTokens = modelResult.finishReason === 'length'
      || (recovery.isMaxOutputTokensError?.(modelResult.text || '') ?? false);

    if (isMaxTokens && allCalls.length === 0 && ctx.maxOutputTokensRecoveryCount < MAX_OUTPUT_TOKENS_RECOVERY) {
      // v7: escalated max tokens — dacă n-am încercat deja, mărim max_tokens
      if (!ctx.escalatedMaxTokens && effectiveMaxTokens < escalatedMaxTokens) {
        ctx.escalatedMaxTokens = true;
        effectiveMaxTokens = escalatedMaxTokens;
        bus.emit({ type: 'max_tokens:escalate', from: maxOutputTokens, to: escalatedMaxTokens });
        continue; // retry same turn cu max tokens mărit
      }

      // Recovery message
      ctx.maxOutputTokensRecoveryCount++;
      bus.emit({ type: 'max_tokens:recovery', attempt: ctx.maxOutputTokensRecoveryCount, maxAttempts: MAX_OUTPUT_TOKENS_RECOVERY });

      const recoveryMsg: Message = {
        role: 'user',
        content: 'Output token limit hit. Resume directly — no apology, no recap. Pick up mid-thought. Break remaining work into smaller pieces.',
      };
      ctx.messages.push(recoveryMsg);
      ctx.entries.push(createEntry('message', ctx.entries[ctx.entries.length - 1].id, recoveryMsg));
      continue;
    }

    if (isMaxTokens && ctx.maxOutputTokensRecoveryCount >= MAX_OUTPUT_TOKENS_RECOVERY) {
      ctx.done = true;
      ctx.stopReason = 'max_output_tokens';
      ctx.finalText = modelResult.text;
      if (deps.onStopFailure) await deps.onStopFailure('max_output_tokens_exhausted', ctx).catch(() => {});
      break;
    }

    // Final answer?
    const finalCall = allCalls.find(tc => tc.name === 'final_answer');
    if (finalCall) {
      ctx.finalText = String(finalCall.arguments.answer || modelResult.text);
      ctx.done = true; ctx.stopReason = 'final_answer';
      bus.emit({ type: 'final_answer', text: ctx.finalText });
      ctx.messages.push({ role: 'assistant', content: modelResult.text || null, tool_calls: allCalls });
      break;
    }

    // No tools → done (cu verificare că nu e max_tokens)
    if (allCalls.length === 0 && !isMaxTokens) {
      ctx.done = true; ctx.stopReason = 'no_tool_calls';
      ctx.finalText = modelResult.text;
      ctx.messages.push({ role: 'assistant', content: modelResult.text });
      break;
    }

    // Push assistant
    ctx.messages.push({ role: 'assistant', content: modelResult.text || null, tool_calls: allCalls });

    // ═════════════════════════════════════════════════════
    // TOOL EXECUTION (ReWOO + v5 patterns)
    // ═════════════════════════════════════════════════════
    const readOnly = allCalls.filter(tc => deps.toolRegistry.get(tc.name)?.readOnly === true && tc.name !== 'final_answer');
    const mutable = allCalls.filter(tc => deps.toolRegistry.get(tc.name)?.readOnly !== true && tc.name !== 'final_answer');

    bus.emit({ type: 'tools:before_batch', count: readOnly.length + mutable.length, readOnlyCount: readOnly.length });

    // Parallel readonly
    if (readOnly.length > 0) {
      const parallel = await Promise.all(readOnly.map(async tc => {
        const start = Date.now();
        try {
          const raw = await deps.toolExecutor(tc, toolCtx);
          const sunk = ctx.resultSink.sink(tc.name, raw.output);
          if (sunk.truncated) bus.emit({ type: 'tool:sunk', toolName: tc.name, truncated: true, originalLength: sunk.originalLength });
          const result: ToolResult = { toolCallId: tc.id, toolName: tc.name, output: sunk.text, isError: raw.isError, durationMs: raw.durationMs || Date.now() - start };
          bus.emit({ type: 'tool:after_execute', result });
          let verifyNote = '';
          if (!result.isError) {
            const verify = verifyToolResult(tc.name, tc.arguments);
            if (verify) {
              bus.emit({ type: 'tool:verified', toolName: tc.name, passed: verify.passed, reason: verify.reason });
              if (!verify.passed) verifyNote = `\n\n[VERIFY FAILED] ${verify.reason}`;
            }
          }
          return { result, verifyNote };
        } catch (err) {
          const result: ToolResult = { toolCallId: tc.id, toolName: tc.name, output: `Error: ${String(err)}`, isError: true, durationMs: Date.now() - start };
          bus.emit({ type: 'tool:after_execute', result });
          return { result, verifyNote: '' };
        }
      }));
      for (const { result, verifyNote } of parallel) {
        ctx.toolResults.push(result);
        ctx.messages.push({ role: 'tool', tool_call_id: result.toolCallId, name: result.toolName, content: result.output + verifyNote });
      }
    }

    // Sequential mutable
    for (const tc of mutable) {
      bus.emit({ type: 'tool:before_execute', toolCall: tc });
      const perm = await permissionGate.check(tc, toolCtx);
      if (!perm.allowed) {
        bus.emit({ type: 'tool:blocked', toolCall: tc, reason: perm.reason || 'Blocked' });
        const r: ToolResult = { toolCallId: tc.id, toolName: tc.name, output: `BLOCKED: ${perm.reason}`, isError: true, durationMs: 0 };
        ctx.toolResults.push(r); ctx.messages.push({ role: 'tool', tool_call_id: r.toolCallId, name: r.toolName, content: r.output });
        continue;
      }
      const start = Date.now();
      let raw: { output: string; isError: boolean; durationMs: number };
      let bashWasFixed = false;
      try {
        raw = await deps.toolExecutor(tc, toolCtx);
      } catch (err: unknown) {
        const errMsg = String((err as { message?: string })?.message || err);
        if (tc.name === 'bash') {
          const cmd = String(tc.arguments.command || tc.arguments.cmd || '');
          const fixed = fixBashCommand(cmd, errMsg);
          if (fixed && fixed !== cmd) {
            try {
              raw = await deps.toolExecutor({ ...tc, arguments: { ...tc.arguments, command: fixed } }, toolCtx);
              bashWasFixed = true;
              bus.emit({ type: 'provider:stream', event: { type: 'bash:auto_fixed', original: cmd.slice(0, 80), fixed: fixed.slice(0, 80) } });
            } catch { raw = { output: `Error (retry failed): ${errMsg}`, isError: true, durationMs: Date.now() - start }; }
          } else { raw = { output: `Error: ${errMsg}`, isError: true, durationMs: Date.now() - start }; }
        } else { raw = { output: `Error: ${errMsg}`, isError: true, durationMs: Date.now() - start }; }
      }

      // Wait tracking
      let waitNote = '';
      if (tc.name === 'wait') {
        const secs = Number(tc.arguments.seconds || tc.arguments.duration || 0);
        ctx.totalWaitTime += secs;
        if (ctx.totalWaitTime >= MAX_WAIT_SECONDS) waitNote = `\n<sys> You have waited ${ctx.totalWaitTime}s total. Do NOT wait longer.</sys>`;
      } else if (tc.name !== 'sleep') { ctx.totalWaitTime = 0; }

      // ResultSink
      const sunk = ctx.resultSink.sink(tc.name, raw.output);
      if (sunk.truncated) bus.emit({ type: 'tool:sunk', toolName: tc.name, truncated: true, originalLength: sunk.originalLength });

      let finalOutput = sunk.text + waitNote;
      if (bashWasFixed) finalOutput += '\n[Auto-fixed quoting in bash command and retried]';

      const result: ToolResult = { toolCallId: tc.id, toolName: tc.name, output: finalOutput, isError: raw.isError && !bashWasFixed, durationMs: raw.durationMs || Date.now() - start };
      ctx.toolResults.push(result);
      bus.emit({ type: 'tool:after_execute', result });

      // Verify
      let verifyNote = '';
      if (!result.isError) {
        const verify = verifyToolResult(tc.name, tc.arguments);
        if (verify) {
          bus.emit({ type: 'tool:verified', toolName: tc.name, passed: verify.passed, reason: verify.reason });
          if (!verify.passed) verifyNote = `\n\n[VERIFY FAILED] ${verify.reason}`;
        }
      }

      ctx.messages.push({ role: 'tool', tool_call_id: result.toolCallId, name: result.toolName, content: result.output + verifyNote });
    }

    bus.emit({ type: 'tools:after_batch', results: ctx.toolResults.slice(-allCalls.length) });

    // Brain update
    ctx.brain.evaluation = `Completed ${allCalls.length} tool call(s) in sub-turn ${localTurns}`;
    ctx.brain.memory = allCalls.map(tc => tc.name).join(', ');
    ctx.brain.nextGoal = ctx.done ? 'Done' : 'Continue';
    bus.emit({ type: 'brain:updated', brain: ctx.brain });
  }

  // v7: onAfterRun hook
  if (deps.onAfterRun) await deps.onAfterRun(ctx);

  ctx.resultSink.cleanOld(30);
  return ctx.done ? 'shortcut' : 'ok';
}

// ═══════════════════════════════════════════════════════════════════
// v7: MICRO-COMPACTION
// ═══════════════════════════════════════════════════════════════════

interface MicroCompactResult { removed: number; savedTokens: number; }

/**
 * Elimină tool results vechi care nu mai sunt relevante.
 * Păstrează system message + ultimele N mesaje.
 */
function applyMicroCompaction(ctx: TurnContext): MicroCompactResult {
  const messages = ctx.messages;
  if (messages.length <= 8) return { removed: 0, savedTokens: 0 };

  // Găsește ultimul user message (boundary)
  let lastUserIdx = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === 'user' && i > 0) { lastUserIdx = i; break; }
  }
  if (lastUserIdx <= 1) return { removed: 0, savedTokens: 0 };

  // Păstrează system + ultimul turn
  const systemMsgs = messages[0]?.role === 'system' ? [messages[0]] : [];
  const recentMsgs = messages.slice(lastUserIdx);
  const toRemove = messages.slice(systemMsgs.length, lastUserIdx);

  if (toRemove.length < 3) return { removed: 0, savedTokens: 0 };

  // Calculează tokeni salvați
  let savedTokens = 0;
  for (const m of toRemove) {
    if (m.content) savedTokens += Math.ceil(m.content.length / DEFAULT_CHARS_PER_TOKEN);
  }

  // Actualizează messages
  ctx.messages = [...systemMsgs, ...recentMsgs];

  // Track removed tool IDs
  for (const m of toRemove) {
    if (m.tool_call_id) ctx.microCompactedToolIds.push(m.tool_call_id);
  }

  return { removed: toRemove.length, savedTokens };
}

// ═══════════════════════════════════════════════════════════════════
// SAVE + RESPOND
// ═══════════════════════════════════════════════════════════════════

async function stateSave(ctx: TurnContext, deps: LoopDeps, bus: EventBus): Promise<string> {
  if (deps.onBeforeSave) await deps.onBeforeSave(ctx);
  const assistantEntry = ctx.modelResult
    ? createEntry('message', ctx.entries[ctx.entries.length - 1].id, { role: 'assistant', content: ctx.modelResult.text || null, tool_calls: ctx.modelResult.toolCalls }, { usage: ctx.modelResult.usage, rawUsage: ctx.modelResult.rawUsage })
    : null;
  if (assistantEntry) ctx.entries.push(assistantEntry);
  if (deps.session) {
    deps.session.entries = [...ctx.entries];
    const cpId = `${deps.session.id}_turn${ctx.turnIndex}`;
    bus.emit({ type: 'checkpoint:save', id: cpId });
    deps.session.save().catch(err => bus.emit({ type: 'checkpoint:save_failed', id: cpId, error: String(err) }));
  }
  if (deps.session) {
    bus.emit({ type: 'consolidation:start', sessionKey: deps.session.id });
    bus.emit({ type: 'consolidation:end', sessionKey: deps.session.id, savedTokens: 0 });
  }
  return 'ok';
}

/**
 * v8 SELF: între SAVE și RESPOND. Fără hook = no-op ('ok'), starea tot traversează.
 * Hook-ul decide slowPath; bucla doar înregistrează, emite și cheamă onSlowPath.
 * Eroarea hook-ului nu omoară turul (fail-open, ca post-sampling), dar se emite.
 */
async function stateSelf(ctx: TurnContext, deps: LoopDeps, bus: EventBus): Promise<string> {
  if (!deps.self?.assess) return 'ok';
  try {
    const assessment = await deps.self.assess({
      userMessage: ctx.msg,
      finalText: ctx.finalText,
      stopReason: ctx.stopReason,
      toolResultCount: ctx.toolResults.length,
      turnTokensUsed: ctx.turnTokensUsed,
      brain: ctx.brain,
    }, ctx);
    if (!assessment) return 'ok';
    ctx.selfAssessment = assessment;
    bus.emit({ type: 'self:assessed', assessment });
    if (assessment.slowPath) {
      ctx.slowPathTriggered = true;
      bus.emit({ type: 'self:slow_path', assessment });
      if (deps.self.onSlowPath) await deps.self.onSlowPath(assessment, ctx).catch(() => {});
      return 'slow_path';
    }
    return 'ok';
  } catch (err) {
    bus.emit({ type: 'self:error', error: String(err) });
    return 'ok';
  }
}

function stateRespond(ctx: TurnContext, _bus: EventBus): string {
  if (!ctx.finalText && ctx.modelResult) ctx.finalText = ctx.modelResult.text;
  return 'ok';
}

function makeResult(
  traceId: string, turnCount: number, stopReason: LoopResult['stopReason'],
  text: string, toolResults: ToolResult[], totalTokens: number,
  budgetExhausted: boolean, fileOps: { readFiles: string[]; modifiedFiles: string[] },
  trace: StateTraceEntry[], sinkStats: { totalStored: number; totalCharsSaved: number },
  realTokens: { input: number; output: number },
  self?: SelfAssessment,
): LoopResult {
  return { text, turnCount, toolResults, totalTokens, budgetExhausted, traceId, stopReason, fileOps, trace, sinkStats, realTokens, self };
}
