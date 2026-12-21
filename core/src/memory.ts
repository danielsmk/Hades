/**
 * Memorie faza 2 — mecanismele lui Lord de pe stick, adaptate Hades.
 *
 * De pe stick (adaptat selectiv, nu copiat orb):
 * - Simi `memory-scoring.ts`: keyword cu stemming/sinonime ×2 (în RRF),
 *   recență Ebbinghaus per tip, ponderi Beta, pinned mereu, health 0–100.
 *   Formulele vin la rândul lor din AgentRecall-MCP (MIT) — atribuire păstrată.
 * - Simi `memory-similarity.ts` + `memory-contradiction.ts`: normalizare RO
 *   fără diacritice, stopwords, tokenMatch pe prefix/sinonime de relație,
 *   contradicție = subiect comun + polaritate opusă.
 * - Simi `memory-heuristic.ts`: euristica RO fără LLM („ține minte că…",
 *   negația înaintea pozitivului), cel mult un candidat per mesaj.
 * - 1-one `merge.ts`: bigram Jaccard 0,75, filtru de zgomot RO, contradicție
 *   negație/sentiment/numeric. 1-one `veracity.ts`: false→0, contested→0,3.
 *   1-one `retrieval/{rrf-fusion,mmr}.ts`: RRF ponderat + MMR diversitate.
 * - Format RMF (File_System_Memory_Architecture): o amintire = Markdown cu
 *   frontmatter + manifest; indexul e rebuildable, vault-ul e adevărul.
 *
 * Modificările Hades (ce nu era pe stick):
 * - Proposal-first: euristica/distilarea/conflictele devin PROPUNERI în inbox,
 *   niciodată scriere directă sau auto-rezolvare tăcută. Aprobarea trece prin
 *   poarta cu digest existentă; ledger-ul păstrează câștigător/scor/motiv.
 * - Tier + disclosure gate: internal/confidential/secret × tip de apelant;
 *   confidential spre cloud = withheld notice; secret = tombstone
 *   neindexat (conținutul nu se stochează deloc).
 * - Versiune/base-version pe fiecare record (repară `replaceAll` fără lock
 *   din Simi: scrierile sunt per-fișier, atomice, cu versiune verificată).
 * - Anchored bate confidence: un fapt ancorat (spus explicit de Lord / pinned)
 *   nu e înlocuit de un candidat mai încrezător; conflictul devine propunere
 *   cu recomandare de păstrare.
 * - Stemming românesc ușor (Simi avea stemmer englezesc + prefix); sinonime RO.
 * - Scope + provenance (harvest conceptual Hivekeep MIT + SenClaw MIT, fără cod
 *   copiat): fiecare amintire/propunere are un scope valid, izolat la dedup,
 *   recall, FTS și manifest; forget șterge fizic doar în scope-ul cerut, cu
 *   ledger fără text/id brut și propuneri pending scrubuite.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync, copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync,
  renameSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { Database } from "bun:sqlite";

export type MemoryType =
  | "episodic" | "fact" | "preference" | "constraint"
  | "decision" | "procedure" | "gotcha";
export type MemoryTier = "internal" | "confidential" | "secret";
export type Veracity =
  | "true" | "likely_true" | "inferred" | "tool" | "imported" | "false" | "contested"
  /** Episod produs de modelul mock: greutate mică, niciodată likely_true. */
  | "mock";
/** Caller-ul derivă exclusiv din scope-ul tokenului de device (auth.ts). */
export type CallerKind = "local" | "cloud";

export const GLOBAL_SCOPE = "global";
export const QUARANTINE_SCOPE = "quarantine";

/** Scope valid: identificator scurt; quarantine e rezervat, nu cerut de apelanți. */
export function isValidMemoryScope(v: unknown): v is string {
  return typeof v === "string"
    && v !== QUARANTINE_SCOPE
    && /^[a-z0-9][a-z0-9:_-]{0,63}$/.test(v);
}

/** Normalizare la citirea de pe disc: lipsă/gol = global, invalid = quarantine. */
function normalizeDiskScope(v: unknown): string {
  if (v === undefined || v === null || v === "") return GLOBAL_SCOPE;
  return isValidMemoryScope(v) ? v : QUARANTINE_SCOPE;
}

export interface MemoryRecord {
  id: string;
  type: MemoryType;
  text: string;
  confidence: number;
  source: string;
  scope: string;
  tier: MemoryTier;
  veracity: Veracity;
  created_at: string;
  updated_at: string;
  /** Bi-temporal (harvest Graphiti): când a devenit / a încetat să fie adevărat. */
  valid_at: string;
  invalid_at: string | null;
  /** Alias legacy pentru invalid_at, păstrat sincronizat. */
  valid_until: string | null;
  superseded_by: string | null;
  access_count: number;
  pinned: boolean;
  anchored: boolean;
  alpha: number;
  beta: number;
  corroboration_count: number;
  version: number;
  file: string;
}

export interface MemoryProposal {
  id: string;
  kind: "new" | "merge" | "conflict" | "supersede";
  text: string;
  type: MemoryType;
  tier: MemoryTier;
  confidence: number;
  source: string;
  scope: string;
  anchored: boolean;
  target_id: string | null;
  base_version: number | null;
  similarity: number;
  conflict_reason: string | null;
  /** Cine ar trebui să câștige, propus — decizia finală e a lui Lord. */
  proposed_winner: "candidate" | "existing";
  reason: string;
  /** Doar pentru tier=secret: hash-ul textului, textul în sine nu se stochează. */
  text_hash?: string;
  status: "pending" | "approved" | "rejected" | "duplicate";
  created_at: string;
  approval_id: string | null;
}

export interface RecallHit {
  id: string;
  text: string;
  score: number;
  source: string;
  scope: string;
  tier: MemoryTier;
  type: MemoryType;
  pinned: boolean;
  withheld: boolean;
}

const DAY_MS = 86_400_000;
/** Forța Ebbinghaus (zile) per tip — din Simi DECAY_S, adaptat tipurilor noastre. */
const DECAY_S: Record<MemoryType, number> = {
  preference: 9999, decision: 9999, constraint: 9999,
  gotcha: 180, procedure: 180, fact: 30, episodic: 14,
};
export const VERACITY_WEIGHTS: Record<Veracity, number> = {
  true: 1.0, likely_true: 0.9, inferred: 0.6, tool: 0.5,
  imported: 0.5, false: 0.0, contested: 0.3, mock: 0.1,
};
const DEDUP_PARAPHRASE = 0.9;
const MERGE_JACCARD = 0.75;
const SUBJECT_THRESHOLD = 0.6;
const CAPACITY_MAX = 500;

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const nowIso = () => new Date().toISOString();

// ─── Normalizare RO (Simi similarity + stemming românesc Hades) ───

export function stripDiacritics(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

const STOPWORDS = new Set([
  "un", "una", "unu", "unei", "unor", "sau", "iar", "dar", "insa", "deci",
  "este", "sunt", "era", "fie", "sa", "se", "de", "la", "in", "pe", "cu",
  "ca", "ce", "cel", "cea", "cei", "cele", "lui", "ale", "ala", "aia",
  "asta", "acest", "acea", "meu", "mea", "mei", "mele", "tau", "foarte",
  "mult", "mai", "prea", "chiar", "doar", "numai", "orice", "toate", "tot",
  "toata", "imi", "iti", "isi", "noi", "voi", "ele", "lor", "nostru",
  "pentru", "dintre", "catre", "are", "cum", "unde", "cand", "cine",
  "cat", "cati", "cata", "care", "fost", "fiind", "the", "and", "but", "for", "with", "this",
  "that", "these", "those", "are", "was", "were", "his", "her", "its",
  "our", "their", "very", "much", "more", "only", "just", "any", "all",
]);

/** Sufixe românești frecvente, tăiate o singură dată, cu gardă de lungime. */
const RO_SUFFIXES = [
  "iilor", "ilor", "elor", "iile", "ile", "ele", "uri", "ului", "ul",
  "eaza", "ezi", "eaza", "esc", "esti", "este", "am", "ai", "au", "at",
  "ut", "it", "a", "ei", "ii", "i", "e", "u",
];

export function stemRo(word: string): string {
  let w = stripDiacritics(word.toLowerCase());
  if (w.length < 5) return w;
  for (const suf of RO_SUFFIXES) {
    if (w.endsWith(suf) && w.length - suf.length >= 4) {
      w = w.slice(0, -suf.length);
      break;
    }
  }
  // Alternanțe frecvente: cafea/cafeaua, casă/casei — prefixul prinde restul.
  return w;
}

const SYNONYM_GROUPS: string[][] = [
  ["memorie", "amintire", "recall", "remember", "retine", "aminte"],
  ["prefer", "ador", "iubesc", "favorit"],
  ["urasc", "detest", "evit", "dislike", "hate"],
  ["vreau", "doresc", "trebuie", "need", "want"],
  ["masina", "automobil", "auto"],
  ["telefon", "mobil", "smartphone", "iphone", "android", "s20"],
  ["calculator", "laptop", "pc", "computer"],
  ["munca", "serviciu", "job", "lucru"],
  ["casa", "acasa", "locuinta", "apartament"],
  ["bani", "salariu", "euro", "pret", "cost"],
  ["deploy", "release", "publish", "launch"],
  ["build", "compile", "bundle"],
  ["api", "endpoint", "route", "handler"],
  ["database", "db", "sqlite", "schema"],
  ["error", "bug", "crash", "fail", "eroare"],
  ["fix", "patch", "repair", "repara"],
  ["test", "spec", "smoke", "verifica"],
];
const SYNONYM_INDEX = new Map<string, Set<string>>();
for (const group of SYNONYM_GROUPS) {
  const stems = group.map(stemRo);
  for (const s of stems) {
    let set = SYNONYM_INDEX.get(s);
    if (!set) SYNONYM_INDEX.set(s, (set = new Set()));
    for (const other of stems) set.add(other);
  }
}

export function contentTokens(text: string): string[] {
  return stripDiacritics(text.toLowerCase())
    .replace(/[^\p{L}\p{N}\s]/gu, " ")
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !STOPWORDS.has(w))
    .map(stemRo);
}

export function tokenMatch(a: string, b: string): boolean {
  if (a === b) return true;
  if (a.length >= 4 && b.length >= 4 && (a.startsWith(b) || b.startsWith(a))) return true;
  const ga = SYNONYM_INDEX.get(a);
  if (ga?.has(b)) return true;
  const gb = SYNONYM_INDEX.get(b);
  return gb ? gb.has(a) : false;
}

const RELATION = new Set(
  ["place", "prefer", "ador", "iubesc", "favorit", "urasc", "detest",
   "evit", "vreau", "doresc", "trebuie", "utilizator", "foloseste",
   "folosesc", "preferă", "preferat"].map(stemRo),
);
function subjectTokens(text: string): string[] {
  return contentTokens(text).filter(
    (t) => ![...RELATION].some((r) => tokenMatch(t, r)),
  );
}
export function overlapTokens(a: string[], b: string[]): number {
  if (!a.length || !b.length) return 0;
  const [short, long] = a.length <= b.length ? [a, b] : [b, a];
  const used = new Set<number>();
  let matched = 0;
  for (const t of short) {
    const i = long.findIndex((u, idx) => !used.has(idx) && tokenMatch(t, u));
    if (i >= 0) { used.add(i); matched++; }
  }
  return matched / Math.max(a.length, b.length);
}
export const paraphraseSimilarity = (a: string, b: string) =>
  overlapTokens(contentTokens(a), contentTokens(b));
export const subjectOverlap = (a: string, b: string) =>
  overlapTokens(subjectTokens(a), subjectTokens(b));

// ─── Scoring Simi (funcții pure) ───

export function keywordExactness(query: string, text: string, precomputed?: string[]): number {
  const raw = contentTokens(query);
  if (!raw.length) return 0;
  const expanded = new Set<string>();
  for (const w of raw) {
    expanded.add(w);
    for (const s of SYNONYM_INDEX.get(w) ?? []) expanded.add(s);
  }
  const textTokens = precomputed ?? contentTokens(text);
  const textNorm = precomputed ? null : stripDiacritics(text.toLowerCase());
  let matches = 0;
  for (const w of expanded) {
    if (textTokens.some((t) => tokenMatch(w, t))
        || (w.length >= 4 && (textNorm ? textNorm.includes(w)
          : textTokens.some((t) => t.includes(w))))) matches++;
  }
  return Math.min(1, matches / raw.length);
}

export const ebbinghaus = (days: number, s: number) =>
  s <= 0 ? 0 : Math.exp(-Math.max(0, days) / s);
export const betaUtility = (alpha: number, beta: number) =>
  alpha + beta === 0 ? 0.5 : Math.max(0, alpha) / (Math.max(0, alpha) + Math.max(0, beta));

export function rrfFuse(lists: Array<{ ids: string[]; weight: number }>, k = 60) {
  const scores = new Map<string, number>();
  for (const { ids, weight } of lists) {
    ids.forEach((id, rank) => {
      scores.set(id, (scores.get(id) ?? 0) + weight / (k + rank + 1));
    });
  }
  return [...scores.entries()]
    .map(([id, score]) => ({ id, score }))
    .sort((a, b) => b.score - a.score);
}

/** MMR (1-one/AGENTIX): relevanță − diversitate, similaritate parafrază. */
export function mmrSelect(
  candidates: Array<{ id: string; relevance: number; text: string; tokens?: string[] }>,
  k: number, lambda = 0.7,
): string[] {
  const remaining = [...candidates];
  const selected: typeof candidates = [];
  const out: string[] = [];
  while (remaining.length && out.length < k) {
    let best = 0, bestScore = -Infinity;
    remaining.forEach((c, i) => {
      const maxSim = selected.reduce(
        (m, s) => Math.max(m, c.tokens && s.tokens
          ? overlapTokens(c.tokens, s.tokens)
          : paraphraseSimilarity(c.text, s.text)), 0);
      const score = lambda * c.relevance - (1 - lambda) * maxSim;
      if (score > bestScore) { bestScore = score; best = i; }
    });
    const chosen = remaining.splice(best, 1)[0]!;
    selected.push(chosen);
    out.push(chosen.id);
  }
  return out;
}

// ─── Contradicție + merge (1-one + Simi, rescris proposal-first) ───

const NEGATION = new Set([
  "nu", "deloc", "niciodata", "nici", "nicio", "niciun",
  "not", "no", "never", "without", "dislike", "hate", "avoid", "urasc", "detest",
]);
export function polarity(text: string): -1 | 1 {
  const low = stripDiacritics(text.toLowerCase());
  if (/n['’]?t\b/.test(low)) return -1;
  const words = low.replace(/[^\p{L}\p{N}\s]/gu, " ").split(/\s+/);
  return words.some((w) => NEGATION.has(w)) ? -1 : 1;
}

export function bigramJaccard(a: string, b: string): number {
  const norm = (s: string) => stripDiacritics(s.toLowerCase());
  const [x, y] = [norm(a), norm(b)];
  if (x === y) return 1;
  const grams = (s: string) => {
    const set = new Set<string>();
    for (let i = 0; i < s.length - 1; i++) set.add(s.slice(i, i + 2));
    return set;
  };
  const [ga, gb] = [grams(x), grams(y)];
  if (!ga.size || !gb.size) return 0;
  let inter = 0;
  for (const g of ga) if (gb.has(g)) inter++;
  return inter / (ga.size + gb.size - inter);
}

export interface Contradiction { contradiction: boolean; confidence: number; reason?: string }

export function detectContradiction(a: string, b: string): Contradiction {
  if (stripDiacritics(a.toLowerCase()) === stripDiacritics(b.toLowerCase())) {
    return { contradiction: false, confidence: 1 };
  }
  const subject = subjectOverlap(a, b);
  // Numeric pe aceeași unitate — semnalul cel mai tare (1-one), dar cere subiect comun.
  const numA = /(\d+(?:[.,]\d+)?)\s*(req|rps|sec|ms|mb|gb|%|tokens|euro|lei|km|kg|ore|min)/i.exec(a);
  const numB = /(\d+(?:[.,]\d+)?)\s*(req|rps|sec|ms|mb|gb|%|tokens|euro|lei|km|kg|ore|min)/i.exec(b);
  if (numA && numB && numA[2]!.toLowerCase() === numB[2]!.toLowerCase()
      && numA[1] !== numB[1] && subject >= 0.4) {
    return {
      contradiction: true, confidence: 0.9,
      reason: `Valori conflictuale ${numA[2]}: ${numA[1]} vs ${numB[1]}`,
    };
  }
  if (subject < SUBJECT_THRESHOLD) return { contradiction: false, confidence: 0.3 };
  if (polarity(a) !== polarity(b)) {
    return { contradiction: true, confidence: 0.8, reason: "Același subiect, polaritate opusă" };
  }
  const pos = /\b(prefer|place|ador|iubesc|favorit|excelent|bun)/i;
  const neg = /\b(urasc|detest|evit|prost|rau|hate|worst)/i;
  const norm = (s: string) => stripDiacritics(s.toLowerCase());
  if ((pos.test(norm(a)) && neg.test(norm(b))) || (neg.test(norm(a)) && pos.test(norm(b)))) {
    return { contradiction: true, confidence: 0.8, reason: "Sentiment opus pe același subiect" };
  }
  return { contradiction: false, confidence: 0.3 };
}

const NOISE = [
  /^(salut|hello|hi|hei|buna|ciao|hola|hey)\b\s*$/i,
  /^(ok|da|nu|yes|no|bine|aha|mhm|thanks|mersi|multumesc( mult)?)\b\s*$/i,
  /^(pa|bye|la revedere|pe curand|noapte buna)\b\s*$/i,
  /^\S+\s*$/, /^.{1,5}$/, /(.)\1{4,}/, /^[\p{Emoji}\s]+$/u,
];
export const isNoise = (text: string) => {
  const t = stripDiacritics(text.trim().toLowerCase());
  return !t || NOISE.some((re) => re.test(t));
};

// ─── Euristică RO fără LLM (Simi) → candidat, nu scriere directă ───

export interface DraftMemory { text: string; type: MemoryType; anchored: boolean }

export function stripPrivate(raw: string): string {
  return raw.replace(/<private>[\s\S]*?<\/private>/gi, " ").trim();
}

const HEURISTIC_RULES: Array<{
  re: RegExp; type: MemoryType; anchored: boolean;
  build: (c: string) => string;
}> = [
  {
    re: /(?<!\p{L})(?:re[țt]ine|[țt]ine minte|memoreaz[aă]|noteaz[aă]|nu uita)(?!\p{L})(?:[- ]?(?:o|te|ti|va))?(?:\s+c[aă])?\s*[:,\-]?\s*(.+)/iu,
    type: "fact", anchored: true, build: (c) => c,
  },
  {
    re: /(?<!\p{L})(?:m[aă] numesc|numele meu (?:e|este)|eu sunt)\s+([\p{Lu}][\p{L}-]{1,30})/u,
    type: "fact", anchored: true, build: (c) => `Utilizatorul se numește ${c}`,
  },
  {
    re: /(?<!\p{L})(?:nu[- ]?mi place|nu [iî]mi place|ur[aă]sc|detest|evit)\s+(.+)/iu,
    type: "preference", anchored: false, build: (c) => `Utilizatorul nu preferă ${c}`,
  },
  {
    re: /(?<!\p{L})(?:prefer|[iî]mi place|prefer s[aă])\s+(.+)/iu,
    type: "preference", anchored: false, build: (c) => `Utilizatorul preferă ${c}`,
  },
  {
    re: /(?<!\p{L})(?:folosesc|utilizez|lucrez cu|lucrez la|scriu [iî]n|rulez)\s+(.+)/iu,
    type: "fact", anchored: false, build: (c) => `Utilizatorul folosește ${c}`,
  },
  {
    re: /(?<!\p{L})(?:[iî]ntotdeauna|mereu|niciodat[aă]|nu vreau s[aă]|s[aă] nu)\s+(.+)/iu,
    type: "constraint", anchored: true, build: (c) => `Constrângere: ${c}`,
  },
];

export function extractHeuristic(raw: string): DraftMemory[] {
  const text = stripPrivate(raw).trim();
  if (!text) return [];
  // Modificare Hades: întrebările nu devin amintiri („Ce prefer eu?” nu e
  // o preferință), decât instrucțiunea explicită de reținere.
  const explicit = /(?<!\p{L})(?:re[țt]ine|[țt]ine minte|memoreaz[aă]|noteaz[aă]|nu uita)(?!\p{L})/iu.test(text);
  if (text.includes("?") && !explicit) return [];
  for (const rule of HEURISTIC_RULES) {
    const m = rule.re.exec(text);
    if (!m) continue;
    const content = (m[1] ?? "").trim().replace(/[\s.?!,;:]+$/u, "").slice(0, 200).trim();
    if (content.length < 3) continue;
    return [{ text: rule.build(content), type: rule.type, anchored: rule.anchored }];
  }
  return [];
}

// ─── Store RMF: Markdown + frontmatter, manifest rebuildable ───

// Confidence din frontmatter: NaN/Infinity/gol/non-numeric -> 0.7; finit în afara [0,1] -> clamp.
function parseConfidence(raw: unknown, fallback = 0.7): number {
  const s = typeof raw === "string" ? raw.trim() : raw;
  const n = s === "" || s === null || s === undefined ? NaN : Number(s);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(1, Math.max(0, n));
}

function parseFrontmatter(raw: string): { fm: Record<string, string>; body: string } {
  if (!raw.startsWith("---\n")) return { fm: {}, body: raw };
  const end = raw.indexOf("\n---", 4);
  if (end < 0) return { fm: {}, body: raw };
  const fm: Record<string, string> = {};
  for (const line of raw.slice(4, end).split("\n")) {
    const i = line.indexOf(":");
    if (i > 0) fm[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return { fm, body: raw.slice(end + 4).replace(/^\n+/, "") };
}

function renderRecord(r: MemoryRecord): string {
  const fm: Array<[string, string]> = [
    ["id", r.id], ["type", r.type], ["confidence", String(r.confidence)],
    ["source", r.source], ["scope", r.scope], ["tier", r.tier], ["veracity", r.veracity],
    ["created_at", r.created_at], ["updated_at", r.updated_at],
    ["valid_at", r.valid_at], ["invalid_at", r.invalid_at ?? ""],
    ["valid_until", r.valid_until ?? ""], ["superseded_by", r.superseded_by ?? ""],
    ["access_count", String(r.access_count)], ["pinned", String(r.pinned)],
    ["anchored", String(r.anchored)], ["alpha", String(r.alpha)],
    ["beta", String(r.beta)], ["corroboration_count", String(r.corroboration_count)],
    ["version", String(r.version)],
  ];
  const body = r.tier === "secret"
    ? "[secret — conținutul nu e stocat și nu e indexat; doar tombstone]"
    : r.text;
  return "---\n" + fm.map(([k, v]) => `${k}: ${v}`).join("\n") + "\n---\n\n" + body + "\n";
}

export interface MemoryStoreOptions {
  /** Index FTS5 (bun:sqlite). Implicit pornit; MEOW_FTS5=0 îl oprește. */
  fts?: boolean;
}

export class MemoryStore {
  readonly dir: string;
  private proposalsPath: string;
  private ledgerPath: string;
  private manifestPath: string;
  /** Index în memorie (optimizarea 4): încărcat la boot, actualizat la write. */
  private records = new Map<string, MemoryRecord>();
  private tokenCache = new Map<string, string[]>();
  private proposalsCache: MemoryProposal[] = [];
  private healthCache: { at: number; value: ReturnType<MemoryStore["computeHealth"]> } | null = null;
  private healthDirty = true;
  /** Perechi duplicate menținute incremental la write (nu O(N²) la status). */
  private duplicateCount = 0;
  /** access_count batch: recall e PUR, contorii se scriu la flush. */
  private pendingAccess = new Map<string, number>();
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private ftsDb: Database | null = null;
  readonly ftsEnabled: boolean;

  constructor(dataDir: string, opts: MemoryStoreOptions = {}) {
    this.dir = join(dataDir, "memory");
    mkdirSync(this.dir, { recursive: true });
    this.proposalsPath = join(this.dir, "proposals.json");
    this.ledgerPath = join(this.dir, "ledger.jsonl");
    this.manifestPath = join(this.dir, "manifest.json");
    this.ftsEnabled = opts.fts ?? process.env.MEOW_FTS5 !== "0";
    this.migrateLegacy();
    this.loadIndex();
    this.proposalsCache = this.loadProposalsFromDisk();
    this.scrubSecretProposals();
    if (this.ftsEnabled) this.initFts(dataDir);
    this.rebuildManifest();
    // Flush periodic al contoarelor de acces (nu ține procesul viu).
    this.flushTimer = setInterval(() => this.flushAccessCounts(), 60_000);
    // SAFETY: unref există pe timerul Node/Bun; cast-ul păstrează tipul
    // portabil și opțional, fără să țină procesul viu în CLI/teste.
    (this.flushTimer as unknown as { unref?: () => void }).unref?.();
  }

  close(): void {
    if (this.flushTimer) clearInterval(this.flushTimer);
    this.flushAccessCounts();
    try { this.ftsDb?.close(); } catch { /* deja închis */ }
    this.ftsDb = null;
  }

  /** Index FTS5 rebuildable peste RMF: fișier derivat, vault-ul e adevărul. */
  private initFts(dataDir: string): void {
    try {
      const db = new Database(join(dataDir, "memory-fts.db"));
      db.run("PRAGMA journal_mode=WAL");
      db.run("PRAGMA busy_timeout=2000");
      // Schema veche nu avea coloana scope: drop + recreate ca index derivat.
      db.run("DROP TABLE IF EXISTS mem_fts");
      db.run("CREATE VIRTUAL TABLE mem_fts USING fts5(id UNINDEXED, scope UNINDEXED, text, tokenize='unicode61 remove_diacritics 2')");
      // Rebuild complet la boot: dovedește că indexul e derivat, nu sursă.
      for (const r of this.records.values()) this.ftsInsert(db, r);
      this.ftsDb = db;
    } catch {
      this.ftsDb = null; // FTS5 indisponibil: recall lexical rămâne funcțional
    }
  }

  private ftsInsert(db: Database, r: MemoryRecord): void {
    // secretul și carantina nu se indexează niciodată
    if (r.tier === "secret" || r.scope === QUARANTINE_SCOPE || !r.text) return;
    db.run("INSERT INTO mem_fts (id, scope, text) VALUES (?, ?, ?)", [r.id, r.scope, r.text]);
  }

  private ftsUpsert(r: MemoryRecord): void {
    if (!this.ftsDb) return;
    try {
      this.ftsDb.run("DELETE FROM mem_fts WHERE id = ?", [r.id]);
      this.ftsInsert(this.ftsDb, r);
    } catch { /* index derivat: eșecul nu blochează vault-ul */ }
  }

  /** BM25 peste FTS5, cu expansiune de sinonime + prefix pe stem-uri RO. */
  private ftsSearch(query: string, scopes: string[], limit = 50): string[] {
    if (!this.ftsDb || !scopes.length) return [];
    const stems = new Set<string>();
    for (const w of contentTokens(query)) {
      stems.add(w);
      for (const syn of SYNONYM_INDEX.get(w) ?? []) stems.add(syn);
    }
    const terms = [...stems].filter((t) => t.length >= 3)
      .map((t) => `"${t.replace(/"/g, "")}"*`);
    if (!terms.length) return [];
    try {
      const placeholders = scopes.map(() => "?").join(",");
      const rows = this.ftsDb
        .query(`SELECT id FROM mem_fts WHERE scope IN (${placeholders}) AND mem_fts MATCH ? ORDER BY bm25(mem_fts) LIMIT ?`)
        .all(...scopes, terms.join(" OR "), limit) as Array<{ id: string }>;
      return rows.map((r) => r.id);
    } catch {
      return [];
    }
  }

  /** Propunerile secret vechi (pre-optimizare) își pierd textul de pe disc. */
  private scrubSecretProposals(): void {
    let changed = false;
    for (const p of this.proposalsCache) {
      if (p.tier === "secret" && p.text) {
        p.text_hash = sha256(p.text);
        p.text = "";
        changed = true;
      }
    }
    if (changed) {
      const bak = this.proposalsPath + ".bak";
      if (existsSync(this.proposalsPath) && !existsSync(bak)) copyFileSync(this.proposalsPath, bak);
      this.saveProposals(this.proposalsCache);
    }
  }

  /**
   * Episoadele vechi + înregistrările fără bi-temporal primesc câmpurile
   * RMF noi, corpul neatins. Backup .bak per fișier înainte de rescriere.
   * Migrare bi-temporală: valid_at = created_at, invalid_at = valid_until.
   */
  private migrateLegacy(): number {
    let migrated = 0;
    for (const file of readdirSync(this.dir).filter((f) => f.endsWith(".md"))) {
      const path = join(this.dir, file);
      const raw = readFileSync(path, "utf8");
      const { fm, body } = parseFrontmatter(raw);
      if (fm.id && fm.version && fm.valid_at !== undefined
          && fm.invalid_at !== undefined && fm.scope !== undefined) continue;
      const bak = path + ".bak";
      if (!existsSync(bak)) copyFileSync(path, bak);
      const created = fm.created_at ?? nowIso();
      const record: MemoryRecord = {
        id: fm.id ?? randomUUID().slice(0, 12),
        type: (fm.type as MemoryType) ?? "episodic",
        text: body.trim(),
        confidence: parseConfidence(fm.confidence),
        source: fm.source ?? "episod migrat",
        scope: normalizeDiskScope(fm.scope),
        tier: isMemoryTier(fm.tier) ? fm.tier : "internal",
        veracity: (fm.veracity as Veracity) ?? "likely_true",
        created_at: created, updated_at: fm.updated_at ?? created,
        valid_at: fm.valid_at || created,
        invalid_at: fm.invalid_at || fm.valid_until || null,
        valid_until: fm.valid_until || fm.invalid_at || null,
        superseded_by: fm.superseded_by || null,
        access_count: Number(fm.access_count ?? 0),
        pinned: fm.pinned === "true",
        anchored: fm.anchored === "true",
        alpha: Number(fm.alpha ?? 1), beta: Number(fm.beta ?? 1),
        corroboration_count: Number(fm.corroboration_count ?? 0),
        version: Number(fm.version ?? 1), file,
      };
      const tmp = path + ".tmp";
      writeFileSync(tmp, renderRecord(record));
      renameSync(tmp, path);
      migrated++;
    }
    return migrated;
  }

  /** Singura citire completă de pe disc: la boot. Restul trăiește în index. */
  private loadIndex(): void {
    this.records.clear();
    for (const file of readdirSync(this.dir).filter((f) => f.endsWith(".md")).sort()) {
      const { fm, body } = parseFrontmatter(readFileSync(join(this.dir, file), "utf8"));
      if (!fm.id) continue;
      const created = fm.created_at ?? "";
      this.records.set(fm.id, {
        id: fm.id, type: (fm.type as MemoryType) ?? "fact",
        text: fm.tier === "secret" ? "" : body.trim(),
        confidence: parseConfidence(fm.confidence),
        source: fm.source ?? "necunoscut",
        scope: normalizeDiskScope(fm.scope),
        tier: isMemoryTier(fm.tier) ? fm.tier : "internal",
        veracity: (fm.veracity as Veracity) ?? "inferred",
        created_at: created, updated_at: fm.updated_at ?? created,
        valid_at: fm.valid_at || created,
        invalid_at: fm.invalid_at || fm.valid_until || null,
        valid_until: fm.valid_until || fm.invalid_at || null,
        superseded_by: fm.superseded_by || null,
        access_count: Number(fm.access_count ?? 0),
        pinned: fm.pinned === "true", anchored: fm.anchored === "true",
        alpha: Number(fm.alpha ?? 1), beta: Number(fm.beta ?? 1),
        corroboration_count: Number(fm.corroboration_count ?? 0),
        version: Number(fm.version ?? 1), file,
      });
      const loaded = this.records.get(fm.id)!;
      this.tokenCache.set(fm.id, loaded.scope === QUARANTINE_SCOPE ? [] : contentTokens(
        fm.tier === "secret" ? "" : body.trim()));
    }
    const counted = [...this.records.values()].filter((r) => this.countedInHealth(r));
    // Candidați prin index inversat (token/sinonim/prefix-4): o pereche cu
    // overlap ≥0.75 are cel puțin un token potrivit, deci o cheie comună.
    const byKey = new Map<string, number[]>();
    counted.forEach((r, idx) => {
      const keys = new Set<string>();
      for (const t of this.tokenCache.get(r.id) ?? []) {
        keys.add(t);
        if (t.length >= 4) keys.add(t.slice(0, 4));
        for (const syn of SYNONYM_INDEX.get(t) ?? []) keys.add(syn);
      }
      for (const k of keys) {
        const scopedKey = `${r.scope}\u0000${k}`;
        const list = byKey.get(scopedKey) ?? [];
        list.push(idx);
        byKey.set(scopedKey, list);
      }
    });
    const candidatePairs = new Set<string>();
    for (const list of byKey.values()) {
      for (let i = 0; i < list.length; i++) {
        for (let j = i + 1; j < list.length; j++) {
          candidatePairs.add(`${list[i]}:${list[j]}`);
        }
      }
    }
    this.duplicateCount = 0;
    for (const pair of candidatePairs) {
      const [i, j] = pair.split(":").map(Number);
      if (overlapTokens(this.tokenCache.get(counted[i!]!.id) ?? [],
                        this.tokenCache.get(counted[j!]!.id) ?? []) >= 0.75) {
        this.duplicateCount++;
      }
    }
  }

  private countedInHealth(r: MemoryRecord): boolean {
    return !r.superseded_by && r.tier !== "secret" && r.scope !== QUARANTINE_SCOPE;
  }

  private duplicatePairsWith(r: MemoryRecord, tokens: string[]): number {
    let n = 0;
    for (const other of this.records.values()) {
      if (other.id === r.id || !this.countedInHealth(other)) continue;
      if (other.scope !== r.scope) continue;
      if (overlapTokens(tokens, this.tokenCache.get(other.id) ?? []) >= 0.75) n++;
    }
    return n;
  }

  private writeRecord(r: MemoryRecord): void {
    const path = join(this.dir, r.file);
    const tmp = path + ".tmp";
    writeFileSync(tmp, renderRecord(r));
    renameSync(tmp, path);
    const old = this.records.get(r.id);
    if (old && this.countedInHealth(old)) {
      this.duplicateCount -= this.duplicatePairsWith(old, this.tokenCache.get(old.id) ?? []);
    }
    this.records.set(r.id, { ...r });
    this.tokenCache.set(r.id, r.scope === QUARANTINE_SCOPE ? [] : contentTokens(r.text));
    if (this.countedInHealth(r)) {
      this.duplicateCount += this.duplicatePairsWith(r, this.tokenCache.get(r.id) ?? []);
    }
    this.healthDirty = true;
    this.ftsUpsert(r);
  }

  /** Din index, fără recitire de disc. Copii: mutarea nu atinge indexul. */
  all(scope?: string): MemoryRecord[] {
    const records = [...this.records.values()];
    const filtered = scope === undefined ? records : records.filter((r) => r.scope === scope);
    return filtered.map((r) => ({ ...r }));
  }

  /** Manifestul e index derivat: se regenerează oricând din vault. */
  rebuildManifest(): { count: number; generated_at: string } {
    const records = this.all();
    const manifest = {
      format: "RMF-1", generated_at: nowIso(), count: records.length,
      records: records.map((r) => ({
        id: r.id, file: r.file, type: r.type, scope: r.scope, tier: r.tier,
        version: r.version, superseded_by: r.superseded_by,
        hash: sha256(`${r.scope}:${r.tier === "secret" ? r.id : r.text}`),
      })),
    };
    const tmp = this.manifestPath + ".tmp";
    writeFileSync(tmp, JSON.stringify(manifest, null, 1));
    renameSync(tmp, this.manifestPath);
    return { count: records.length, generated_at: manifest.generated_at };
  }

  private ledger(entry: Record<string, unknown>): void {
    appendFileSync(this.ledgerPath, JSON.stringify({ ts: nowIso(), ...entry }) + "\n");
  }

  /**
   * Scriere directă în vault — NU pentru episoade de misiune: acelea sunt
   * istoric operațional separat (vezi core.recordMissionHistory), iar
   * faptele ajung în memorie doar prin propose()+aprobare (proposal-first).
   * Rămâne doar pentru seed explicit/teste care își asumă scrierea directă.
   */
  addEpisode(text: string, source: string,
             opts: { veracity?: Veracity; scope?: string } = {}): MemoryRecord {
    const scope = opts.scope ?? GLOBAL_SCOPE;
    if (!isValidMemoryScope(scope)) {
      throw new Error(`scope invalid: ${String(scope)}`);
    }
    const id = randomUUID().slice(0, 12);
    const ts = nowIso();
    const record: MemoryRecord = {
      id, type: "episodic", text, confidence: 0.7, source,
      scope,
      tier: "internal", veracity: opts.veracity ?? "likely_true",
      created_at: ts, updated_at: ts, valid_at: ts, invalid_at: null,
      valid_until: null, superseded_by: null,
      access_count: 0, pinned: false, anchored: false,
      alpha: 1, beta: 1, corroboration_count: 0, version: 1,
      file: `${ts.replace(/[:.]/g, "-")}-${id}.md`,
    };
    this.writeRecord(record);
    this.rebuildManifest();
    return record;
  }

  // ─── Propuneri proposal-first ───

  proposals(scope?: string): MemoryProposal[] {
    const list = scope === undefined
      ? this.proposalsCache
      : this.proposalsCache.filter((p) => p.scope === scope);
    return list.map((p) => ({ ...p }));
  }

  private loadProposalsFromDisk(): MemoryProposal[] {
    if (!existsSync(this.proposalsPath)) return [];
    try {
      const parsed = JSON.parse(readFileSync(this.proposalsPath, "utf8")) as MemoryProposal[];
      return Array.isArray(parsed)
        ? parsed.map((p) => ({ ...p, scope: normalizeDiskScope(p.scope) }))
        : [];
    } catch { return []; }
  }

  private saveProposals(list: MemoryProposal[]): void {
    this.proposalsCache = list.map((p) => ({ ...p }));
    this.healthDirty = true;
    const tmp = this.proposalsPath + ".tmp";
    writeFileSync(tmp, JSON.stringify(list, null, 1));
    renameSync(tmp, this.proposalsPath);
  }

  /**
   * Candidatul NU scrie direct: dedup → propunere merge; contradicție →
   * propunere conflict cu câștigător propus; altfel propunere new.
   * Anchored bate confidence la recomandare.
   */
  propose(input: {
    text: string; type?: MemoryType; tier?: MemoryTier;
    confidence?: number; source?: string; anchored?: boolean; scope?: string;
  }): MemoryProposal {
    const scope = input.scope ?? GLOBAL_SCOPE;
    if (!isValidMemoryScope(scope)) {
      throw new Error(`scope invalid: ${String(scope)}`);
    }
    const rawText = stripPrivate(input.text).trim().slice(0, 1000);
    const isSecret = (input.tier ?? "internal") === "secret";
    // Secret: textul NU se stochează nicăieri — doar hash-ul lui. Nici
    // comparația de dedup/conflict nu rulează pe el (ar lăsa urme în ledger).
    const text = isSecret ? "" : rawText;
    const records = isSecret ? []
      : this.all().filter((r) => r.scope === scope && !r.superseded_by && r.tier !== "secret");
    let best: { record: MemoryRecord; sim: number; jaccard: number } | null = null;
    for (const record of records) {
      const sim = paraphraseSimilarity(text, record.text);
      const jaccard = bigramJaccard(text, record.text);
      if (!best || Math.max(sim, jaccard) > Math.max(best.sim, best.jaccard)) {
        best = { record, sim, jaccard };
      }
    }
    const base: MemoryProposal = {
      id: randomUUID().slice(0, 8),
      kind: "new", text, ...(isSecret ? { text_hash: sha256(rawText) } : {}),
      type: input.type ?? "fact",
      tier: input.tier ?? "internal",
      // NaN/non-finit -> 0.8 (default neutru), altfel clamp [0,1].
      confidence: Number.isFinite(input.confidence)
        ? Math.min(1, Math.max(0, input.confidence as number))
        : 0.8,
      source: input.source ?? "propunere",
      scope,
      anchored: input.anchored ?? false,
      target_id: null, base_version: null, similarity: 0,
      conflict_reason: null, proposed_winner: "candidate",
      reason: isSecret
        ? "secret: conținut nestocat, doar tombstone după aprobare"
        : "fapt nou, fără duplicat sau conflict detectat",
      status: "pending", created_at: nowIso(), approval_id: null,
    };
    if (best && (best.sim >= DEDUP_PARAPHRASE || best.jaccard >= MERGE_JACCARD
        || subjectOverlap(text, best.record.text) >= SUBJECT_THRESHOLD)) {
      const contra = detectContradiction(text, best.record.text);
      if (contra.contradiction) {
        base.kind = "conflict";
        base.target_id = best.record.id;
        base.base_version = best.record.version;
        base.similarity = Number(Math.max(best.sim, best.jaccard).toFixed(3));
        base.conflict_reason = contra.reason ?? "contradicție";
        // Anchored bate confidence; altfel candidatul nou, mai proaspăt, e propus.
        const existingWins = best.record.anchored || best.record.pinned;
        base.proposed_winner = existingWins ? "existing" : "candidate";
        base.reason = existingWins
          ? `conflict cu fapt ancorat (${best.record.id}); recomand păstrarea existentului, candidatul devine contested`
          : `conflict cu ${best.record.id} (${contra.reason}); recomand candidatul nou, existentul devine superseded`;
      } else if (best.sim >= DEDUP_PARAPHRASE || best.jaccard >= MERGE_JACCARD) {
        base.kind = "merge";
        base.target_id = best.record.id;
        base.base_version = best.record.version;
        base.similarity = Number(Math.max(best.sim, best.jaccard).toFixed(3));
        base.reason = `parafrază/duplicat al ${best.record.id} (sim ${base.similarity}); coroborare, nu amintire nouă`;
      }
    } else if (best) {
      // Contradicție pe subiect comun chiar fără similaritate mare de parafrază.
      const contra = records
        .map((record) => ({ record, c: detectContradiction(text, record.text) }))
        .find((x) => x.c.contradiction);
      if (contra) {
        base.kind = "conflict";
        base.target_id = contra.record.id;
        base.base_version = contra.record.version;
        base.similarity = Number(subjectOverlap(text, contra.record.text).toFixed(3));
        base.conflict_reason = contra.c.reason ?? "contradicție";
        const existingWins = contra.record.anchored || contra.record.pinned;
        base.proposed_winner = existingWins ? "existing" : "candidate";
        base.reason = existingWins
          ? `conflict cu fapt ancorat (${contra.record.id}); recomand păstrarea existentului`
          : `conflict cu ${contra.record.id} (${contra.c.reason}); recomand candidatul nou`;
      }
    }
    const list = this.proposals();
    list.push(base);
    this.saveProposals(list);
    this.ledger({
      event: "proposal:created", id: base.id, kind: base.kind, scope: base.scope,
      target_id: base.target_id, similarity: base.similarity,
      proposed_winner: base.proposed_winner, reason: base.reason,
    });
    return base;
  }

  attachApproval(proposalId: string, approvalId: string): void {
    const list = this.proposals();
    const p = list.find((x) => x.id === proposalId);
    if (p) { p.approval_id = approvalId; this.saveProposals(list); }
  }

  /** Aplică propunerea aprobată prin poartă. Verifică base-version. */
  applyProposal(proposalId: string): { ok: boolean; detail: string } {
    const list = this.proposals();
    const p = list.find((x) => x.id === proposalId);
    if (!p) return { ok: false, detail: "propunere inexistentă" };
    // Idempotent: reaplicarea după crash (approved_pending_exec) nu dublează.
    if (p.status === "approved") return { ok: true, detail: "deja aplicată — idempotent, fără dublare" };
    if (p.status !== "pending") return { ok: false, detail: `propunere deja ${p.status}` };
    if (!isValidMemoryScope(p.scope)) {
      return { ok: false, detail: `scope invalid: ${String(p.scope)}` };
    }
    const records = this.all();
    const target = p.target_id ? records.find((r) => r.id === p.target_id) : undefined;
    if (target && target.scope !== p.scope) {
      this.ledger({ event: "proposal:scope_mismatch", id: p.id, target_id: target.id,
        scope: p.scope, target_scope: target.scope });
      return { ok: false, detail: `SCOPE_MISMATCH: propunere ${p.scope}, țintă ${target.scope}` };
    }
    if (target && p.base_version !== null && target.version !== p.base_version) {
      this.ledger({ event: "proposal:version_conflict", id: p.id, target_id: target.id,
        base_version: p.base_version, current_version: target.version });
      return { ok: false, detail: `VERSION_CONFLICT: baza ${p.base_version}, curent ${target.version}` };
    }
    let detail = "";
    if (p.kind === "merge" && target) {
      target.corroboration_count += 1;
      target.alpha += 1;
      const baseConfidence = Number.isFinite(target.confidence) ? target.confidence : 0.7;
      target.confidence = Math.min(0.99, baseConfidence + 0.05);
      target.updated_at = nowIso();
      target.version += 1;
      this.writeRecord(target);
      detail = `coroborat ${target.id} (x${target.corroboration_count}), fără duplicat`;
    } else if (p.kind === "conflict" && target && p.proposed_winner === "existing") {
      const id = randomUUID().slice(0, 12);
      const ts = nowIso();
      this.writeRecord({
        id, type: p.type, text: p.text, confidence: p.confidence, source: p.source,
        scope: p.scope,
        tier: p.tier, veracity: "contested", created_at: ts, updated_at: ts,
        valid_at: ts, invalid_at: null,
        valid_until: null, superseded_by: null, access_count: 0,
        pinned: false, anchored: p.anchored, alpha: 1, beta: 1,
        corroboration_count: 0, version: 1,
        file: `${ts.replace(/[:.]/g, "-")}-${id}.md`,
      });
      detail = `existentul ancorat ${target.id} păstrat; candidatul salvat ca contested (${id})`;
    } else {
      const id = randomUUID().slice(0, 12);
      const ts = nowIso();
      const record: MemoryRecord = {
        id, type: p.type, text: p.tier === "secret" ? "" : p.text,
        confidence: p.confidence, source: p.source, scope: p.scope, tier: p.tier,
        veracity: p.anchored ? "true" : "likely_true",
        created_at: ts, updated_at: ts, valid_at: ts, invalid_at: null,
        valid_until: null, superseded_by: null,
        access_count: 0, pinned: false, anchored: p.anchored,
        alpha: 1, beta: 1, corroboration_count: 0, version: 1,
        file: `${ts.replace(/[:.]/g, "-")}-${id}.md`,
      };
      this.writeRecord(record);
      if (p.kind === "conflict" && target) {
        target.superseded_by = id;
        target.invalid_at = ts; // bi-temporal: a încetat să fie adevărat acum
        target.valid_until = ts;
        target.updated_at = ts;
        target.version += 1;
        this.writeRecord(target);
        detail = `candidatul ${id} câștigă; ${target.id} superseded (păstrat, nu șters)`;
      } else {
        detail = p.tier === "secret"
          ? `tombstone secret ${id} (conținut nestocat)`
          : `amintire nouă ${id}`;
      }
    }
    p.status = "approved";
    this.saveProposals(list);
    this.ledger({ event: "proposal:approved", id: p.id, kind: p.kind, scope: p.scope, detail });
    this.rebuildManifest();
    return { ok: true, detail };
  }

  rejectProposal(proposalId: string): void {
    const list = this.proposals();
    const p = list.find((x) => x.id === proposalId);
    if (p && p.status === "pending") {
      p.status = "rejected";
      this.saveProposals(list);
      this.ledger({ event: "proposal:rejected", id: p.id, kind: p.kind });
    }
  }

  /**
   * Forget scope-bound: șterge fizic doar recordul din scope-ul cerut, scrub
   * propunerile pending care-l ținteau și scrie ledger fără text/id brut.
   */
  forget(id: string, scope: string): boolean {
    if (!isValidMemoryScope(scope)) return false;
    const record = this.records.get(id);
    if (!record || record.scope !== scope) return false;
    if (this.countedInHealth(record)) {
      this.duplicateCount -= this.duplicatePairsWith(record, this.tokenCache.get(id) ?? []);
    }
    const path = join(this.dir, record.file);
    try { if (existsSync(path)) unlinkSync(path); } catch { /* deja absent */ }
    try {
      const bak = path + ".bak";
      if (existsSync(bak)) unlinkSync(bak);
    } catch { /* deja absent */ }
    this.records.delete(id);
    this.tokenCache.delete(id);
    this.pendingAccess.delete(id);
    if (this.ftsDb) {
      try {
        this.ftsDb.run("DELETE FROM mem_fts WHERE id = ?", [id]);
        this.ftsDb.run("PRAGMA wal_checkpoint(TRUNCATE)");
      } catch { /* index derivat */ }
    }
    const forgottenText = record.text;
    const list = this.proposals();
    let changed = false;
    for (const p of list) {
      if (p.status === "pending" && p.target_id === id) {
        if (p.text) p.text_hash = sha256(p.text);
        p.text = "";
        p.status = "rejected";
        p.reason = "țintă uitată (forget)";
        changed = true;
      } else if (forgottenText && p.text === forgottenText) {
        // Propuneri deja aprobate cu același text: nu păstrăm textul uitat pe disc.
        p.text_hash = sha256(p.text);
        p.text = "";
        changed = true;
      }
    }
    if (changed) this.saveProposals(list);
    this.ledger({ event: "memory:forgot", scope, id_hash: sha256(id) });
    this.rebuildManifest();
    this.healthDirty = true;
    return true;
  }

  /** Feedback Beta: folosit = alpha++, corectat/ignorat = beta++. */
  feedback(id: string, useful: boolean): boolean {
    const record = this.all().find((r) => r.id === id);
    if (!record) return false;
    if (useful) record.alpha += 1; else record.beta += 1;
    record.updated_at = nowIso();
    record.version += 1;
    this.writeRecord(record);
    this.ledger({ event: "memory:feedback", id, useful });
    return true;
  }

  // ─── Retrieval: RRF(keyword×2 + recență + Beta, veracity, MMR, tier ───

  private tierAllowed(tier: MemoryTier, caller: CallerKind): boolean {
    if (tier === "secret") return false; // tombstone: nimeni nu citește conținut
    if (tier === "confidential") return caller === "local";
    return true;
  }

  /**
   * Recall PUR (optimizarea 4): nicio scriere pe disc; access_count se
   * adună în memorie și se scrie la flushAccessCounts (periodic / mission end).
   * opts.asOf (ISO): faptele valide la momentul acela, inclusiv cele
   * superseded ulterior (bi-temporal). opts.useFts=false = baseline lexical
   * pentru held-out înainte/după.
   */
  recall(query: string, caller: CallerKind = "local", topK = 5, now = Date.now(),
         opts: { asOf?: string; useFts?: boolean; scope?: string; scopes?: string[] } = {}): RecallHit[] {
    // asOf prezent dar invalid/gol = fail-closed ([]), nu stare curentă.
    const asOfMs = opts.asOf === undefined ? null : Date.parse(opts.asOf);
    if (asOfMs !== null && Number.isNaN(asOfMs)) return [];
    const reqScopes = new Set<string>();
    const hasScope = opts.scope !== undefined;
    const hasScopes = opts.scopes !== undefined;
    if (!hasScope && !hasScopes) reqScopes.add(GLOBAL_SCOPE);
    if (hasScope) reqScopes.add(opts.scope as string);
    if (hasScopes) for (const s of opts.scopes!) reqScopes.add(s);
    if (!reqScopes.size) return [];
    for (const s of reqScopes) if (!isValidMemoryScope(s)) return [];
    // Filtrarea pe scope se aplică înainte de visible/asOf/pinned/withheld.
    const records = this.all().filter((r) => reqScopes.has(r.scope)).filter((r) => {
      if (asOfMs !== null) {
        const from = Date.parse(r.valid_at || r.created_at);
        const until = r.invalid_at ? Date.parse(r.invalid_at) : null;
        return from <= asOfMs && (until === null || until > asOfMs);
      }
      return !r.superseded_by;
    });
    const visible = records.filter((r) => r.tier !== "secret");
    const visibleIds = new Set(visible.map((r) => r.id));
    const byKeyword = [...visible]
      .map((r) => ({ r, s: keywordExactness(query, r.text, this.tokenCache.get(r.id)) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s);
    const ftsIds = (opts.useFts ?? this.ftsEnabled)
      ? this.ftsSearch(query, [...reqScopes]).filter((id) => visibleIds.has(id))
      : [];
    const byRecency = [...visible]
      .map((r) => ({
        r,
        s: ebbinghaus((now - Date.parse(r.updated_at || r.created_at)) / DAY_MS, DECAY_S[r.type]),
      }))
      .sort((a, b) => b.s - a.s);
    const byBeta = [...visible]
      .map((r) => ({ r, s: betaUtility(r.alpha, r.beta) }))
      .sort((a, b) => b.s - a.s);
    const fused = rrfFuse([
      { ids: byKeyword.map((x) => x.r.id), weight: 2 },
      ...(ftsIds.length ? [{ ids: ftsIds, weight: 1.5 }] : []),
      { ids: byRecency.map((x) => x.r.id), weight: 1 },
      { ids: byBeta.map((x) => x.r.id), weight: 0.5 },
    ]);
    const maxScore = fused[0]?.score ?? 1;
    const keywordIds = new Set(byKeyword.map((x) => x.r.id));
    const ftsIdSet = new Set(ftsIds);
    const scored = fused
      .map(({ id, score }) => {
        const r = visible.find((x) => x.id === id)!;
        const relevance = (score / maxScore)
          * VERACITY_WEIGHTS[r.veracity]
          * (0.5 + 0.5 * r.confidence);
        return { r, relevance };
      })
      .filter((x) => x.relevance > 0)
      // Relevanța lexicală/FTS rămâne poarta: recența singură nu inventează recall.
      .filter((x) => keywordIds.has(x.r.id) || ftsIdSet.has(x.r.id) || x.r.pinned);
    const diversified = mmrSelect(
      scored.map((x) => ({
        id: x.r.id, relevance: x.relevance, text: x.r.text,
        tokens: this.tokenCache.get(x.r.id),
      })),
      topK,
    );
    const hits: RecallHit[] = [];
    const seen = new Set<string>();
    // Pinned mereu în context (Simi correction-first), supus tier-ului.
    for (const r of visible.filter((x) => x.pinned)) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
      hits.push(this.toHit(r, 1, caller));
    }
    for (const id of diversified) {
      if (seen.has(id) || hits.length >= topK + visible.filter((x) => x.pinned).length) continue;
      const x = scored.find((s) => s.r.id === id)!;
      seen.add(id);
      hits.push(this.toHit(x.r, Number(x.relevance.toFixed(3)), caller));
    }
    // Batch în memorie, fără scriere: flush periodic / la mission end.
    for (const hit of hits) {
      if (hit.withheld) continue;
      this.pendingAccess.set(hit.id, (this.pendingAccess.get(hit.id) ?? 0) + 1);
    }
    return hits.slice(0, topK + visible.filter((x) => x.pinned).length);
  }

  /** Scrie contoarele de acces adunate de recall (o dată, în batch). */
  flushAccessCounts(): number {
    if (!this.pendingAccess.size) return 0;
    let flushed = 0;
    for (const [id, n] of this.pendingAccess) {
      const r = this.records.get(id);
      if (!r) continue;
      // Doar contorul: versiunea și updated_at rămân, base-version e cinstit.
      this.writeRecord({ ...r, access_count: r.access_count + n });
      flushed++;
    }
    this.pendingAccess.clear();
    return flushed;
  }

  private toHit(r: MemoryRecord, score: number, caller: CallerKind): RecallHit {
    const allowed = this.tierAllowed(r.tier, caller);
    return {
      id: r.id,
      text: allowed ? r.text : `[withheld: memorie ${r.tier}, cere aprobarea lui Lord]`,
      score, source: r.source, scope: r.scope, tier: r.tier, type: r.type,
      pinned: r.pinned, withheld: !allowed,
    };
  }

  /**
   * Health 0–100 (Simi), cu cache: recalculat doar după o scriere sau la
   * TTL 60s — status-ul nu-l mai plătește O(N²) la fiecare poll.
   */
  health(now = Date.now()): { overall: number; total: number; proposals_pending: number;
    duplicates: number; contradictions: number; stale: number } {
    if (this.healthCache && !this.healthDirty && now - this.healthCache.at < 60_000) {
      return this.healthCache.value;
    }
    const value = this.computeHealth(now);
    this.healthCache = { at: now, value };
    this.healthDirty = false;
    return value;
  }

  private computeHealth(now: number): { overall: number; total: number; proposals_pending: number;
    duplicates: number; contradictions: number; stale: number } {
    const records = this.all().filter((r) => this.countedInHealth(r));
    const total = records.length;
    const duplicates = this.duplicateCount;
    const pending = this.proposalsCache.filter((p) => p.status === "pending");
    const contradictions = pending.filter((p) => p.kind === "conflict").length
      + records.filter((r) => r.veracity === "contested").length;
    const stale = records.filter((r) => !r.pinned
      && ebbinghaus((now - Date.parse(r.updated_at || r.created_at)) / DAY_MS, DECAY_S[r.type]) < 0.3).length;
    if (total === 0) {
      return { overall: 100, total: 0, proposals_pending: pending.length, duplicates: 0, contradictions: 0, stale: 0 };
    }
    const dupScore = Math.max(0, 100 - (duplicates / total) * 200);
    const contraScore = Math.max(0, 100 - contradictions * 15);
    const freshScore = Math.max(0, 100 - (stale / total) * 100);
    const capScore = total <= CAPACITY_MAX * 0.8 ? 100
      : Math.max(0, 100 - ((total / CAPACITY_MAX - 0.8) / 0.7) * 100);
    const overall = Math.round(
      dupScore * 0.3 + contraScore * 0.3 + freshScore * 0.25 + capScore * 0.15);
    return { overall, total, proposals_pending: pending.length, duplicates, contradictions, stale };
  }

}
/** Type-guard pentru tier-ul de memorie (fail-closed pe valori necunoscute). */
export function isMemoryTier(value: unknown): value is MemoryTier {
  return value === "internal" || value === "confidential" || value === "secret";
}
