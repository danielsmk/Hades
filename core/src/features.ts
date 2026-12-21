/**
 * Felii Muse-like (2026-12-20): conversații separate (side chats),
 * goals+tracking, joburi programate, feed proactiv. Store JSON atomic
 * în data/features.json; adevărul rămâne pe disc, indexul e memoria.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";

export interface ConvMessage { role: "lord" | "hades"; text: string; ts: string; mission_id: string | null }
export interface Conversation {
  id: string; title: string; created_at: string; updated_at: string;
  messages: ConvMessage[];
}
export interface Goal {
  id: string; title: string; state: "active" | "done";
  created_at: string; closed_at: string | null;
}
export interface Job {
  id: string; title: string; mission_text: string; interval_minutes: number;
  enabled: boolean; created_at: string;
  last_run_at: string | null; next_run_at: string; runs: number;
}
export interface FeedCard {
  id: string; title: string; body: string; source: string; created_at: string;
}
interface Data {
  conversations: Conversation[]; active_id: string | null;
  goals: Goal[]; jobs: Job[]; feed: FeedCard[];
}

const now = () => new Date().toISOString();
const id8 = () => randomUUID().slice(0, 8);

function esteObiect(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Conversație din JSON: id/title string, messages array; restul câmpurilor normalizate. */
function convValida(v: unknown): Conversation | null {
  if (!esteObiect(v)) return null;
  if (typeof v.id !== "string" || v.id.length === 0) return null;
  if (typeof v.title !== "string") return null;
  if (!Array.isArray(v.messages)) return null;
  const ts = typeof v.created_at === "string" ? v.created_at : now();
  return {
    id: v.id,
    title: v.title,
    created_at: ts,
    updated_at: typeof v.updated_at === "string" ? v.updated_at : ts,
    messages: v.messages as ConvMessage[],
  };
}

export class FeaturesStore {
  private data: Data;
  private path: string;
  constructor(dataDir: string) {
    mkdirSync(dataDir, { recursive: true });
    this.path = join(dataDir, "features.json");
    this.data = { conversations: [], active_id: null, goals: [], jobs: [], feed: [] };
    if (existsSync(this.path)) {
      try {
        const parsed = JSON.parse(readFileSync(this.path, "utf8")) as Partial<Data>;
        const conversations = Array.isArray(parsed.conversations)
          ? parsed.conversations.map(convValida).filter((c): c is Conversation => c !== null)
          : [];
        const activeId = typeof parsed.active_id === "string"
          && conversations.some((c) => c.id === parsed.active_id)
          ? parsed.active_id : (conversations[0]?.id ?? null);
        this.data = {
          conversations, active_id: activeId,
          goals: Array.isArray(parsed.goals) ? parsed.goals : [],
          jobs: Array.isArray(parsed.jobs) ? parsed.jobs : [],
          feed: Array.isArray(parsed.feed) ? parsed.feed : [],
        };
      } catch { /* fișier corupt: pornim curat, nu crapă core-ul */ }
    }
    if (!this.data.conversations.length) {
      const c = this.createConversation("Principală");
      this.data.active_id = c.id;
      this.save();
    }
  }
  private save(): void {
    const tmp = this.path + ".tmp";
    writeFileSync(tmp, JSON.stringify(this.data, null, 1));
    renameSync(tmp, this.path);
  }

  // ─── Conversații ───
  conversations(): { conversations: Conversation[]; active_id: string | null } {
    return { conversations: this.data.conversations, active_id: this.data.active_id };
  }
  createConversation(title: string): Conversation {
    const c: Conversation = {
      id: id8(), title: (title || "Conversație nouă").slice(0, 80),
      created_at: now(), updated_at: now(), messages: [],
    };
    this.data.conversations.push(c);
    this.data.active_id = c.id;
    this.save();
    return c;
  }
  setActive(id: string): boolean {
    if (!this.data.conversations.some((c) => c.id === id)) return false;
    this.data.active_id = id;
    this.save();
    return true;
  }
  activeId(): string | null { return this.data.active_id; }
  conversation(id: string | null | undefined): Conversation | null {
    return this.data.conversations.find((c) => c.id === id)
      ?? this.data.conversations.find((c) => c.id === this.data.active_id)
      ?? this.data.conversations[0]
      ?? null;
  }
  appendMessage(convId: string | null | undefined, role: "lord" | "hades",
                text: string, missionId: string | null): void {
    const c = this.conversation(convId);
    if (!c) {
      throw new Error("appendMessage: nu există nicio conversație în care să scriu mesajul");
    }
    c.messages.push({ role, text: text.slice(0, 4000), ts: now(), mission_id: missionId });
    if (c.messages.length > 200) c.messages.splice(0, c.messages.length - 200);
    c.updated_at = now();
    this.save();
  }
  /** Contextul conversației pentru buclă: ultimele schimburi, separat per conversație. */
  contextFor(convId: string | null | undefined, max = 6): string {
    const c = this.conversation(convId);
    if (!c || !c.messages.length) return "";
    const tail = c.messages.slice(-max)
      .map((m) => `${m.role === "lord" ? "Lord" : "Hades"}: ${m.text.slice(0, 400)}`)
      .join("\n");
    return `\n\n[Context conversația „${c.title}” — doar această conversație]\n${tail}`;
  }

  // ─── Goals + tracking ───
  goals(): Goal[] { return this.data.goals; }
  addGoal(title: string): Goal {
    const clean = typeof title === "string" ? title.trim() : "";
    if (!clean) throw new Error("addGoal: titlu goal gol sau non-string");
    const g: Goal = {
      id: id8(), title: clean.slice(0, 160), state: "active",
      created_at: now(), closed_at: null,
    };
    this.data.goals.push(g);
    this.save();
    return g;
  }
  closeGoal(id: string): boolean {
    const g = this.data.goals.find((x) => x.id === id);
    if (!g || g.state === "done") return false;
    g.state = "done"; g.closed_at = now();
    this.save();
    return true;
  }
  goal(id: string | null | undefined): Goal | null {
    return this.data.goals.find((g) => g.id === id) ?? null;
  }

  // ─── Joburi programate ───
  jobs(): Job[] { return this.data.jobs; }
  addJob(title: string, missionText: string, intervalMinutes: number,
         deterministicId?: string): Job {
    // ID determinist (din aprobare): reluarea după crash returnează jobul
    // existent, nu creează unul dublu.
    if (deterministicId) {
      const existing = this.data.jobs.find((x) => x.id === deterministicId);
      if (existing) return existing;
    }
    const interval = Math.max(1, Math.min(10080, Math.floor(intervalMinutes) || 60));
    const j: Job = {
      id: deterministicId ?? id8(), title: title.slice(0, 120), mission_text: missionText.slice(0, 1000),
      interval_minutes: interval, enabled: true, created_at: now(),
      last_run_at: null,
      next_run_at: new Date(Date.now() + interval * 60_000).toISOString(),
      runs: 0,
    };
    this.data.jobs.push(j);
    this.save();
    return j;
  }
  toggleJob(id: string, enabled: boolean): boolean {
    const j = this.data.jobs.find((x) => x.id === id);
    if (!j) return false;
    j.enabled = enabled;
    if (enabled) j.next_run_at = new Date(Date.now() + j.interval_minutes * 60_000).toISOString();
    this.save();
    return true;
  }
  dueJobs(at = Date.now()): Job[] {
    // `at` nevalid: nu declar nimic due (altfel comparatiile cu NaN ascund joburi).
    if (!Number.isFinite(at)) return [];
    return this.data.jobs.filter((j) => {
      // enabled strict true: "false"/1 din JSON nu conteaza.
      if (j.enabled !== true) return false;
      const urmator = Date.parse(j.next_run_at);
      // next_run_at corupt = due (fail-visible), nu job pierdut tacut.
      if (Number.isNaN(urmator)) return true;
      return urmator <= at;
    });
  }
  markJobRun(id: string): void {
    const j = this.data.jobs.find((x) => x.id === id);
    if (!j) return;
    j.last_run_at = now();
    j.runs += 1;
    j.next_run_at = new Date(Date.now() + j.interval_minutes * 60_000).toISOString();
    this.save();
  }

  // ─── Feed proactiv ───
  feed(): FeedCard[] { return this.data.feed.slice(-30).reverse(); }
  addFeedCard(title: string, body: string, source: string): FeedCard {
    const card: FeedCard = {
      id: id8(), title: normalizeFeedTitle(title), body: body.slice(0, 600),
      source: source.slice(0, 160), created_at: now(),
    };
    // Dedup pe titlu+zi: feed-ul nu repetă același card.
    const day = card.created_at.slice(0, 10);
    const existing = this.data.feed.find((c) => c.title === card.title
      && c.created_at.slice(0, 10) === day);
    if (existing) { existing.body = card.body; existing.source = card.source; this.save(); return existing; }
    this.data.feed.push(card);
    if (this.data.feed.length > 100) this.data.feed.splice(0, this.data.feed.length - 100);
    this.save();
    return card;
  }
}
/** Titlu de feed normalizat: trim + plafon 120 (aceeași limită ca la creare). */
export function normalizeFeedTitle(title: string): string {
  return title.trim().slice(0, 120);
}
