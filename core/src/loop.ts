/**
 * loop.ts — copia meow-core a loop-v8 al lui Lord (~/workspace/tools/loop-v8/,
 * originalul NEATINS). 2026-12-20, optimizarea 3 Hades↔pi: tăiat codul mort
 * demonstrabil neatins de calea OpenAI-compatible a core-ului — parsarea
 * [TOOL:...] din stream, verifyToolResult bash/edit, fixBashCommand,
 * INTENT_PATTERNS EN, micro-compaction, resultSink (înlocuit de cap de
 * output în core), reactive compaction, injecția mid-turn, strategiile
 * default nefolosite (core-ul le injectează pe toate) și PAD-ul din SELF.
 * Invariantele rămân: buclă pură, LoopDeps injectate,
 * FSM RESTORE→COMPACT→CLASSIFY→BUILD→RUN→SAVE→SELF→RESPOND→DONE.
 */
/**
 * ⚡ SOTA Agent Loop v8 (copie meow-core, curățată 2026-12-20)
 * FSM 8 stări, buclă pură, LoopDeps injectate, entry-based compaction,
 * real token tracking, max_output_tokens recovery, turn budget, SELF.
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
  type: 'message' | 'compaction' | 'system';
  message?: Message;
  timestamp: number;
  usage?: { promptTokens: number; completionTokens: number; totalTokens: number };
  /** v7: raw usage from API (authoritative) */
  rawUsage?: { input_tokens: number; output_tokens: number };
  summary?: string;
  firstKeptEntryId?: string;
  tokensBefore?: number;
  fileOps?: { readFiles: string[]; modifiedFiles: string[] };
}

// ─── Streaming ─────────────────────────────────────────

export type StreamEvent =
  | { type: 'text_delta'; delta: string }
  | { type: 'reasoning_delta'; delta: string }
  | { type: 'tool_call_begin'; id: string; name: string }
  | { type: 'tool_call_delta'; id: string; args: string }
  | { type: 'tool_call_end'; id: string; arguments: Record<string, unknown> }
  | { type: 'stop'; finishReason: string }
  | { type: 'error'; message: string; status?: number };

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
  /** v7: detectează dacă un mesaj e prompt-too-long */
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


  trace: StateTraceEntry[];

  retryAttempt: number;
  willRetry: boolean;

  totalWaitTime: number;

  // ─── v7: query.ts patterns ──────────────────────────
  /** Tokeni consumați în această tură (din API usage real) */
  turnTokensUsed: number;
  /** Max output tokens recovery attempts în această tură */
  maxOutputTokensRecoveryCount: number;
  /** Ultimul finish reason — pentru detectare max_output_tokens */
  lastFinishReason: string;
  // ─── v8: token accounting cumulat + SELF ────────────
  /** Suma usage pe TOATE apelurile model din RUN (fix: v7 număra doar ultimul) */
  usageTotals: { promptTokens: number; completionTokens: number; realInput: number; realOutput: number; modelCalls: number };
  selfAssessment?: SelfAssessment;
  slowPathTriggered: boolean;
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
  | { type: 'auto_retry:start'; attempt: number; maxAttempts: number; delayMs: number; errorMessage: string }
  | { type: 'auto_retry:end'; success: boolean; attempt: number; finalError?: string }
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
  abortSignal?: AbortSignal;
  env?: Record<string, string>;

  // ─── Straturi injectate de core (fără default-uri moarte în copie) ──
  memoryRetriever?: MemoryRetriever;
  toolSelector: ToolSelector;
  compaction: CompactionStrategy;
  recovery?: RecoveryStrategy;
  budget: TokenBudget;
  /** v7: turn-level budget */
  turnBudget?: TurnBudget;
  permissionGate: PermissionGate;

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

  /** v8: hook-uri SELF (surprisal/RPE); opțional, bucla rămâne pură */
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
  stopReason: 'final_answer' | 'no_tool_calls' | 'max_turns' | 'budget_exhausted' | 'aborted' | 'fatal_error' | 'max_output_tokens' | 'prompt_too_long';
  fileOps: { readFiles: string[]; modifiedFiles: string[] };
  trace: StateTraceEntry[];
  /** v8: evaluarea SELF a ultimului tur, dacă hook-ul a rulat */
  self?: SelfAssessment;
}

// ═══════════════════════════════════════════════════════════════════
// CONSTANTE
// ═══════════════════════════════════════════════════════════════════

const DEFAULT_MAX_TURNS = 50;
const DEFAULT_MAX_OUTPUT_TOKENS = 2048;
const MAX_RECOVERY_ATTEMPTS = 3;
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
    if (entry.type === 'compaction' && entry.summary) {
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

// ═══════════════════════════════════════════════════════════════════
// SOTA AGENT LOOP v7 — MAIN
// ═══════════════════════════════════════════════════════════════════

export async function runSotaLoop(deps: LoopDeps, userMessage: string): Promise<LoopResult> {
  if (!deps.models || deps.models.length === 0) {
    throw new Error('LoopDeps.models must contain at least one ModelEntry');
  }

  const traceId = deps.traceId || genId();
  const maxTurns = Number.isInteger(deps.maxTurns) && (deps.maxTurns as number) > 0
    ? deps.maxTurns as number : DEFAULT_MAX_TURNS;
  const maxOutputTokens = Number.isInteger(deps.maxOutputTokens) && (deps.maxOutputTokens as number) > 0
    ? deps.maxOutputTokens as number : DEFAULT_MAX_OUTPUT_TOKENS;
  const recovery = deps.recovery || defaultRecoveryStrategy();
  const permissionGate = deps.permissionGate;
  const toolSelector = deps.toolSelector;
  const bus = deps.bus;

  let modelIndex = 0;
  const charsPerToken = deps.models[modelIndex].charsPerToken;
  const budget = deps.budget;
  const turnBudget = deps.turnBudget || createTurnBudget();
  const estimator = createTokenEstimator(charsPerToken);
  const compaction = deps.compaction;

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
  let entries: MessageEntry[] =
    [createEntry('system', rootId, { role: 'system', content: systemPrompt })];

  entries.push(createEntry('message', entries[entries.length - 1].id, { role: 'user', content: userMessage }));

  let turnIndex = 0;
  let totalInputTokens = 0;
  let totalOutputTokens = 0;
  /** v7: tokeni reali din API */
  let totalRealInputTokens = 0;
  let totalRealOutputTokens = 0;
  const allToolResults: ToolResult[] = [];
  let finalResult: LoopResult | null = null;

  bus.emit({ type: 'session:before_start', sessionId: traceId });

  // ═══════════════════════════════════════════════════════
  // MULTI-TURN LOOP
  // ═══════════════════════════════════════════════════════
  while (turnIndex < maxTurns && !finalResult) {
    if (deps.abortSignal?.aborted) {
      finalResult = makeResult(traceId, turnIndex, 'aborted', '', allToolResults, totalInputTokens + totalOutputTokens, false, getCumulativeFileOps(entries), [], { input: totalRealInputTokens, output: totalRealOutputTokens });
      break;
    }
    if (budget.exhausted) {
      bus.emit({ type: 'budget:exhausted' });
      finalResult = makeResult(traceId, turnIndex, 'budget_exhausted', '', allToolResults, totalInputTokens + totalOutputTokens, true, getCumulativeFileOps(entries), [], { input: totalRealInputTokens, output: totalRealOutputTokens });
      break;
    }
    if (budget.warningLevel !== 'normal') {
      bus.emit({ type: 'budget:warning', usedPercent: (budget.used / budget.limit) * 100 });
    }

    turnIndex++;
    turnBudget.reset();
    bus.emit({ type: 'turn:before_start', turnIndex });

    const ctx: TurnContext = {
      msg: userMessage, sessionKey: traceId, state: TurnState.RESTORE,
      turnId: `${traceId}_${turnIndex}`, turnIndex,
      entries: [...entries], messages: [], brain: { evaluation: '', memory: '', nextGoal: '' },
      systemPrompt, modelIndex, selectedTools: [], toolResults: [],
      finalText: '', stopReason: 'no_tool_calls', done: false,
      trace: [],
      retryAttempt: 0, willRetry: false,
      totalWaitTime: 0,
      turnTokensUsed: 0, maxOutputTokensRecoveryCount: 0,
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
        event = await runState(ctx, deps, compaction, recovery, estimator, budget, turnBudget, toolSelector, permissionGate, toolCtx, maxOutputTokens, bus, maxTurns);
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

    bus.emit({ type: 'turn:after_end', turnIndex, done: ctx.done, willRetry: ctx.willRetry });

    if (ctx.done) {
      finalResult = makeResult(traceId, turnIndex, ctx.stopReason, ctx.finalText, allToolResults, totalInputTokens + totalOutputTokens, budget.exhausted, getCumulativeFileOps(entries), ctx.trace, { input: totalRealInputTokens, output: totalRealOutputTokens }, ctx.selfAssessment);
      // v7: stop success hook
      if (deps.onStopSuccess) { await deps.onStopSuccess(finalResult).catch(() => {}); }
    }
  }

  if (!finalResult) {
    finalResult = makeResult(traceId, turnIndex, 'max_turns', '(max turns reached)', allToolResults, totalInputTokens + totalOutputTokens, budget.exhausted, getCumulativeFileOps(entries), [], { input: totalRealInputTokens, output: totalRealOutputTokens });
  }

  bus.emit({ type: 'session:after_end', sessionId: traceId, totalTurns: turnIndex });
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
  permissionGate: PermissionGate,
  toolCtx: ToolExecuteContext, maxOutputTokens: number,
  bus: EventBus, maxTurns: number,
): Promise<string> {
  switch (ctx.state) {
    case TurnState.RESTORE: return 'ok'; // fără sesiune persistentă în copie: RESTORE e no-op cinstit
    case TurnState.COMPACT: return await stateCompact(ctx, deps, compaction, estimator, bus);
    case TurnState.CLASSIFY: return await stateClassify(ctx, deps, bus);
    case TurnState.BUILD: return await stateBuild(ctx, deps, toolSelector, estimator, bus);
    case TurnState.RUN: return await stateRunV7(ctx, deps, recovery, budget, turnBudget, permissionGate, toolCtx, maxOutputTokens, bus, maxTurns);
    case TurnState.SAVE: return await stateSave(ctx, deps, bus);
    case TurnState.SELF: return await stateSelf(ctx, deps, bus);
    case TurnState.RESPOND: return stateRespond(ctx, bus);
    default: return 'ok';
  }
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
    const r = await cm.callModel(sm, { tools: [], signal: deps.abortSignal || new AbortController().signal, maxTokens: Math.min(1024, cm.maxContextTokens >> 2), callbacks: { onToken: () => {}, onReasoning: () => {}, onToolCallBegin: () => {}, onToolCallDelta: () => {} } });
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
  // INTENT_PATTERNS EN tăiat: pe misiuni RO nu prindea nimic. Intent general.
  ctx.brain.intent = 'general';
  ctx.brain.nextGoal = 'Process request';
  bus.emit({ type: 'classify:intent', intent: 'general', confidence: 0.3 });
  bus.emit({ type: 'brain:updated', brain: ctx.brain });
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
// STATE RUN — max_tokens recovery, turn budget, real token tracking
// ═══════════════════════════════════════════════════════════════════

async function stateRunV7(
  ctx: TurnContext, deps: LoopDeps,
  recovery: RecoveryStrategy,
  budget: TokenBudget,
  turnBudget: TurnBudget, permissionGate: PermissionGate,
  toolCtx: ToolExecuteContext, maxOutputTokens: number,
  bus: EventBus, maxTurns: number,
): Promise<string> {
  let localTurns = 0;
  let done = false;

  while (!done && localTurns < maxTurns) {
    localTurns++;

    // Budget gate
    if (budget.exhausted) { ctx.done = true; ctx.stopReason = 'budget_exhausted'; break; }
    if (!turnBudget.canContinue) {
      bus.emit({ type: 'turn_budget:exhausted', used: turnBudget.used, limit: turnBudget.limit });
      ctx.done = true; ctx.stopReason = 'budget_exhausted'; break;
    }

    // Tool selection
    let tools = ctx.selectedTools;
    if (tools.length === 0) {
      const allTools = deps.toolRegistry.list();
      tools = await deps.toolSelector.selectTools(ctx.msg, allTools, ctx.brain.intent);
      const always = deps.toolSelector.alwaysAvailable();
      for (const t of always) { if (!tools.find(x => x.name === t.name)) tools.push(t); }
      if (!tools.find(t => t.name === 'final_answer')) tools = [...tools, { ...FINAL_ANSWER_TOOL_DEF }];
    }

    // LLM CALL OpenAI-compatible (tool_calls native, fără parsare [TOOL:])
    let modelResult: CallModelResult;
    let calledModel = deps.models[ctx.modelIndex];
    let recoveryAttempt = 0;

    while (true) {
      // Recalculează modelul curent per incercare din ctx.modelIndex
      const currentModel = deps.models[ctx.modelIndex];
      bus.emit({ type: 'provider:before_call', modelName: currentModel.name, modelIndex: ctx.modelIndex });
      try {
        calledModel = currentModel;
        modelResult = await currentModel.callModel(ctx.messages, {
          tools, signal: deps.abortSignal || new AbortController().signal,
          maxTokens: maxOutputTokens,
          callbacks: {
            onToken: (delta) =>
              bus.emit({ type: 'provider:stream', event: { type: 'text_delta', delta } }),
            onReasoning: (d) => bus.emit({ type: 'provider:stream', event: { type: 'reasoning_delta', delta: d } }),
            onToolCallBegin: (id, name) => bus.emit({ type: 'provider:stream', event: { type: 'tool_call_begin', id, name } }),
            onToolCallDelta: (id, args) => bus.emit({ type: 'provider:stream', event: { type: 'tool_call_delta', id, args } }),
          },
        });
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

        if (action.classification === 'overflow') {
          // Fără reactive compaction în copie: overflow = fatal, nu retry orb.
          ctx.stopReason = 'prompt_too_long';
          bus.emit({ type: 'error:fatal', message: String(err) });
          if (deps.onStopFailure) await deps.onStopFailure(String(err), ctx).catch(() => {});
          throw err;
        }
        if (action.retryDelayMs) await cancelableSleep(action.retryDelayMs, deps.abortSignal);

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
      modelName: calledModel.name,
      usage: modelResult.usage,
      realTokens: { input: real.input, output: real.output },
    });

    // v7: post-sampling hooks
    if (deps.onPostSampling) {
      await deps.onPostSampling(ctx.messages, ctx).catch(() => {});
      bus.emit({ type: 'post_sampling:hook_run', hookCount: 1 });
    }

    // ═════════════════════════════════════════════════════
    // v7: MAX OUTPUT TOKENS RECOVERY
    // ═════════════════════════════════════════════════════
    const allCalls = [...modelResult.toolCalls];
    const isMaxTokens = modelResult.finishReason === 'length'
      || (recovery.isMaxOutputTokensError?.(modelResult.text || '') ?? false);

    if (isMaxTokens && allCalls.length === 0 && ctx.maxOutputTokensRecoveryCount < MAX_OUTPUT_TOKENS_RECOVERY) {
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
          const result: ToolResult = { toolCallId: tc.id, toolName: tc.name, output: raw.output, isError: raw.isError, durationMs: raw.durationMs || Date.now() - start };
          bus.emit({ type: 'tool:after_execute', result });
          return { result, verifyNote: '' };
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
      try {
        raw = await deps.toolExecutor(tc, toolCtx);
      } catch (err: unknown) {
        const errMsg = String((err as { message?: string })?.message || err);
        raw = { output: `Error: ${errMsg}`, isError: true, durationMs: Date.now() - start };
      }

      // Wait tracking
      let waitNote = '';
      if (tc.name === 'wait') {
        const secs = Number(tc.arguments.seconds || tc.arguments.duration || 0);
        ctx.totalWaitTime += secs;
        if (ctx.totalWaitTime >= MAX_WAIT_SECONDS) waitNote = `\n<sys> You have waited ${ctx.totalWaitTime}s total. Do NOT wait longer.</sys>`;
      } else if (tc.name !== 'sleep') { ctx.totalWaitTime = 0; }

      const result: ToolResult = { toolCallId: tc.id, toolName: tc.name, output: raw.output + waitNote, isError: raw.isError, durationMs: raw.durationMs || Date.now() - start };
      ctx.toolResults.push(result);
      bus.emit({ type: 'tool:after_execute', result });
      ctx.messages.push({ role: 'tool', tool_call_id: result.toolCallId, name: result.toolName, content: result.output });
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

  return ctx.done ? 'shortcut' : 'ok';
}

// ═══════════════════════════════════════════════════════════════════
// SAVE + RESPOND
// ═══════════════════════════════════════════════════════════════════

async function stateSave(ctx: TurnContext, deps: LoopDeps, _bus: EventBus): Promise<string> {
  if (deps.onBeforeSave) await deps.onBeforeSave(ctx);
  const assistantEntry = ctx.modelResult
    ? createEntry('message', ctx.entries[ctx.entries.length - 1].id, { role: 'assistant', content: ctx.modelResult.text || null, tool_calls: ctx.modelResult.toolCalls }, { usage: ctx.modelResult.usage, rawUsage: ctx.modelResult.rawUsage })
    : null;
  if (assistantEntry) ctx.entries.push(assistantEntry);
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
  trace: StateTraceEntry[],
  realTokens: { input: number; output: number },
  self?: SelfAssessment,
): LoopResult {
  return { text, turnCount, toolResults, totalTokens, budgetExhausted, traceId, stopReason, fileOps, trace, realTokens, self };
}

/** Type-guard pentru clasa de eroare a buclei (fail-closed pe necunoscute). */
export function isErrorClass(value: unknown): value is ErrorClass {
  return value === "overflow" || value === "retryable"
    || value === "fatal" || value === "max_output_tokens";
}
