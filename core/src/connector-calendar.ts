/**
 * Conector Google Calendar READ-ONLY, pregătit până la gate (felia 3,
 * lotul „Continuă” 2026-12-20). Modul IZOLAT: nu montează rute HTTP,
 * nu e cablat în tool-urile core-ului, nu atinge memoria — coordonatorul
 * îl integrează după aprobarea lui Lord. Fără credențiale reale aici:
 * providerul și schimbul de tokenuri sunt injectate (fixture în teste).
 *
 * Goal: Hades răspunde „ce am azi/mâine” din calendarul real, fără
 * nicio cale de scriere în calendar.
 * Metrică: 0 endpoint-uri de date mutabile (enumerare în manifest),
 * 0 apeluri la provider pe payload alterat / fără grant per device,
 * output ≤25 evenimente și ≤8000 caractere, 0 tokenuri/coduri/text de
 * eveniment în loguri, 0 persistență automată în memorie.
 *
 * De ce Calendar, nu Gmail: scope-ul gmail.readonly e „restricted” la
 * Google (verificare + evaluare de securitate pentru uz public) și
 * aduce corpuri MIME/atașamente de plafonat; calendar.events.readonly
 * e doar „sensitive”, un singur endpoint de listare, câmpuri structurate,
 * fără corpuri. Efort și suprafață de risc mai mici pentru aceeași felie.
 *
 * Invariante:
 * - Scope unic, exact: calendar.events.readonly. Orice scope întors de
 *   provider în plus (ex. calendar complet) = refuz, nimic stocat.
 * - Grant PER DEVICE: tokenul de device (local sau cloud) singur nu
 *   ajunge; fără grant activ pentru acel device_id = refuz înainte de
 *   orice apel. Cloud are nevoie în plus de allow_cloud explicit la
 *   acordarea grantului (implicit false).
 * - OAuth Authorization Code + PKCE (S256), state one-time legat de
 *   device, TTL 10 min, callback doar loopback (127.0.0.1/localhost).
 * - Payload strict allowlist; chei în plus / tipuri greșite / fereastră
 *   prea mare = refuz înainte de apel. Digestul payload-ului poate fi
 *   legat de aprobare (gate): payload alterat după aprobare = refuz,
 *   tot înainte de apel.
 * - Minimizare la ieșire: fără description, fără organizer, fără
 *   attendees (nici măcar număr — nu cerem câmpurile), fără htmlLink.
 *   Summary/location trunchiate, total plafonat.
 * - Loguri: doar coduri de eveniment + contoare. Niciodată token, cod
 *   OAuth, summary, location sau corpul erorii de la provider.
 * - Tokenurile trăiesc doar în vault-ul injectat (implicit în memorie,
 *   pierdute la restart = re-consimțământ). Persistența refresh tokenului
 *   e decizie de gate/live, nu e făcută aici pe ascuns.
 */
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { DeviceScope } from "./auth.ts";

export const CALENDAR_READONLY_SCOPE =
  "https://www.googleapis.com/auth/calendar.events.readonly";
export const GOOGLE_AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
export const GOOGLE_TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
export const CALENDAR_API_BASE = "https://www.googleapis.com/calendar/v3";

export const MAX_EVENTS = 25;
export const MAX_OUTPUT_CHARS = 8000;
export const MAX_WINDOW_DAYS = 31;
export const STATE_TTL_MS = 10 * 60_000;
const SUMMARY_CAP = 120;
const LOCATION_CAP = 120;
const ID_CAP = 128;

/** Contextul device-ului apelant — derivat din tokenul core, nu din payload. */
export interface DeviceContext {
  device_id: string;
  scope: DeviceScope;
}

export interface CalendarGrant {
  device_id: string;
  provider: "google-calendar";
  scope: typeof CALENDAR_READONLY_SCOPE;
  /** Cloud poate citi doar dacă owner-ul a bifat explicit la grant. */
  allow_cloud: boolean;
  granted_at: string;
  revoked: boolean;
}

export interface StoredTokens {
  access_token: string;
  refresh_token: string | null;
  expires_at: number; // epoch ms
  scope: string;
}

/** Vault injectabil. Implicit: doar în memorie, nimic pe disc. */
export interface TokenVault {
  get(deviceId: string): StoredTokens | null;
  put(deviceId: string, tokens: StoredTokens): void;
  delete(deviceId: string): void;
}
export class InMemoryTokenVault implements TokenVault {
  private map = new Map<string, StoredTokens>();
  get(deviceId: string): StoredTokens | null { return this.map.get(deviceId) ?? null; }
  put(deviceId: string, tokens: StoredTokens): void { this.map.set(deviceId, tokens); }
  delete(deviceId: string): void { this.map.delete(deviceId); }
}

/** Răspunsul brut al schimbului de tokenuri (injectat; fixture în teste). */
export interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope: string;
  token_type: string;
}
export interface TokenExchanger {
  exchangeCode(input: {
    code: string; code_verifier: string; redirect_uri: string; client_id: string;
  }): Promise<TokenResponse>;
  refresh(input: { refresh_token: string; client_id: string }): Promise<TokenResponse>;
}

/** Provider de date injectat. Singura operație posibilă: listare. */
export interface CalendarProvider {
  listEvents(input: {
    calendar_id: string; time_min: string; time_max: string;
    max_results: number; access_token: string;
  }): Promise<unknown>;
}

export type ConnectorErrorCode =
  | "VALIDATION" | "UNKNOWN_TOOL" | "GRANT_REQUIRED" | "GRANT_REVOKED"
  | "CLOUD_NOT_ALLOWED" | "DIGEST_MISMATCH" | "STATE_INVALID"
  | "SCOPE_REJECTED" | "TOKEN_EXPIRED" | "PROVIDER_ERROR" | "PROVIDER_SHAPE";

export class ConnectorError extends Error {
  constructor(public code: ConnectorErrorCode, public http: number) {
    // Mesajul e doar codul: niciun detaliu de la provider/payload în erori.
    super(code);
  }
}

export type ConnectorLog = (event: string, fields: Record<string, number | string>) => void;
const noopLog: ConnectorLog = () => {};

// ─── Manifest: enumerarea completă a suprafeței (dovada 0 mutații) ───

export interface ManifestEntry {
  name: string;
  kind: "tool" | "provider_data" | "oauth_control";
  method: string;
  target: string;
  mutates_provider_data: boolean;
}

export function connectorManifest(): ManifestEntry[] {
  return [
    { name: "calendar_list_events", kind: "tool", method: "GET",
      target: "tool:calendar_list_events", mutates_provider_data: false },
    { name: "calendar_connector_status", kind: "tool", method: "GET",
      target: "tool:calendar_connector_status", mutates_provider_data: false },
    { name: "events.list", kind: "provider_data", method: "GET",
      target: `${CALENDAR_API_BASE}/calendars/{calendar_id}/events`,
      mutates_provider_data: false },
    // Control-plane OAuth: schimbul de cod/refresh e singurul POST și nu
    // atinge datele din calendar. Nu există revocare la provider aici
    // (doar ștergere locală); revocarea din contul Google rămâne manuală.
    { name: "oauth.token_exchange", kind: "oauth_control", method: "POST",
      target: GOOGLE_TOKEN_ENDPOINT, mutates_provider_data: false },
    { name: "oauth.token_refresh", kind: "oauth_control", method: "POST",
      target: GOOGLE_TOKEN_ENDPOINT, mutates_provider_data: false },
  ];
}
/** Rute HTTP montate de modul: niciuna (izolat până la integrare). */
export const CONNECTOR_ROUTES: string[] = [];
export const CONNECTOR_TOOLS = ["calendar_list_events", "calendar_connector_status"] as const;
export type ConnectorTool = (typeof CONNECTOR_TOOLS)[number];

// ─── PKCE + state one-time ───

const B64URL = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
function b64url(bytes: Uint8Array): string {
  let out = "";
  for (let i = 0; i < bytes.length; i += 3) {
    const a = bytes[i]!, b = bytes[i + 1], c = bytes[i + 2];
    out += B64URL[a >> 2] + B64URL[((a & 3) << 4) | ((b ?? 0) >> 4)];
    if (b !== undefined) out += B64URL[((b & 15) << 2) | ((c ?? 0) >> 6)];
    if (c !== undefined) out += B64URL[c & 63];
  }
  return out;
}

export function generateCodeVerifier(): string {
  // 64 octeți → 86 caractere base64url, în intervalul RFC 7636 (43–128).
  return b64url(randomBytes(64));
}
export function codeChallengeS256(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64")
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

interface PendingState {
  device_id: string;
  code_verifier: string;
  redirect_uri: string;
  allow_cloud: boolean;
  expires_at: number;
}

export class OAuthStateStore {
  private pending = new Map<string, PendingState>(); // cheie: hash(state)
  constructor(private nowFn: () => number = Date.now) {}
  issue(input: Omit<PendingState, "expires_at">): string {
    const now = this.nowFn();
    for (const [k, v] of this.pending) {
      if (v.expires_at <= now) this.pending.delete(k);
    }
    const state = b64url(randomBytes(32));
    const key = createHash("sha256").update(state).digest("hex");
    this.pending.set(key, { ...input, expires_at: now + STATE_TTL_MS });
    return state;
  }
  /** One-time: consumă indiferent de rezultat după potrivire; replay = null. */
  consume(state: string, deviceId: string): PendingState | null {
    if (typeof state !== "string" || state.length < 16 || state.length > 256) return null;
    const key = createHash("sha256").update(state).digest("hex");
    const found = this.pending.get(key);
    if (!found) return null;
    this.pending.delete(key);
    if (found.expires_at <= this.nowFn()) return null;
    const a = Buffer.from(found.device_id), b = Buffer.from(deviceId);
    if (a.length !== b.length || !timingSafeEqual(a, b)) return null;
    return found;
  }
  get size(): number { return this.pending.size; }
}

export function isLoopbackRedirect(uri: string): boolean {
  try {
    const u = new URL(uri);
    return u.protocol === "http:"
      && (u.hostname === "127.0.0.1" || u.hostname === "localhost" || u.hostname === "[::1]")
      && !u.username && !u.password && !u.search && !u.hash;
  } catch { return false; }
}

// ─── Validare payload (allowlist strict, înainte de orice apel) ───

export interface ListEventsInput {
  calendar_id: string;
  time_min: string;
  time_max: string;
  max_results: number;
}
const PAYLOAD_KEYS = new Set(["calendar_id", "time_min", "time_max", "max_results"]);
const CALENDAR_ID_RE = /^[A-Za-z0-9._@-]{1,128}$/;

export function validateListPayload(payload: unknown): ListEventsInput {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    throw new ConnectorError("VALIDATION", 400);
  }
  for (const key of Object.keys(payload as Record<string, unknown>)) {
    if (!PAYLOAD_KEYS.has(key)) throw new ConnectorError("VALIDATION", 400);
  }
  const p = payload as Record<string, unknown>;
  const calendarId = p.calendar_id === undefined ? "primary" : p.calendar_id;
  if (typeof calendarId !== "string" || !CALENDAR_ID_RE.test(calendarId)
      || calendarId.includes("..")) {
    throw new ConnectorError("VALIDATION", 400);
  }
  if (typeof p.time_min !== "string" || typeof p.time_max !== "string") {
    throw new ConnectorError("VALIDATION", 400);
  }
  const min = Date.parse(p.time_min), max = Date.parse(p.time_max);
  if (!Number.isFinite(min) || !Number.isFinite(max) || min >= max
      || max - min > MAX_WINDOW_DAYS * 86_400_000) {
    throw new ConnectorError("VALIDATION", 400);
  }
  let maxResults = MAX_EVENTS;
  if (p.max_results !== undefined) {
    if (typeof p.max_results !== "number" || !Number.isInteger(p.max_results)
        || p.max_results < 1 || p.max_results > MAX_EVENTS) {
      throw new ConnectorError("VALIDATION", 400);
    }
    maxResults = p.max_results;
  }
  return {
    calendar_id: calendarId,
    time_min: new Date(min).toISOString(),
    time_max: new Date(max).toISOString(),
    max_results: maxResults,
  };
}

/** Digest canonic al payload-ului validat — legătura cu gate-ul de aprobare. */
export function payloadDigest(tool: string, input: ListEventsInput): string {
  const canonical = JSON.stringify({
    tool, calendar_id: input.calendar_id, time_min: input.time_min,
    time_max: input.time_max, max_results: input.max_results,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

// ─── Mapare răspuns provider: minimizare + plafoane ───

export interface CalendarEventOut {
  id: string;
  summary: string;
  location: string | null;
  start: string;
  end: string;
  all_day: boolean;
  status: string;
}
export interface ListEventsOut {
  ok: true;
  tool: "calendar_list_events";
  classification: "confidential";
  memory: "not_persisted";
  events: CalendarEventOut[];
  truncated: boolean;
}

const str = (v: unknown, cap: number): string =>
  typeof v === "string" ? v.slice(0, cap) : "";

export function mapProviderEvents(raw: unknown, maxResults: number): ListEventsOut {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ConnectorError("PROVIDER_SHAPE", 502);
  }
  const items = (raw as Record<string, unknown>).items;
  if (items !== undefined && !Array.isArray(items)) {
    throw new ConnectorError("PROVIDER_SHAPE", 502);
  }
  const list = (items ?? []) as unknown[];
  const events: CalendarEventOut[] = [];
  let truncated = list.length > maxResults;
  for (const item of list.slice(0, maxResults)) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const e = item as Record<string, unknown>;
    const start = (e.start ?? {}) as Record<string, unknown>;
    const end = (e.end ?? {}) as Record<string, unknown>;
    const startStr = str(start.dateTime, 64) || str(start.date, 64);
    const endStr = str(end.dateTime, 64) || str(end.date, 64);
    if (!startStr) continue; // fără start nu e eveniment utilizabil
    events.push({
      id: str(e.id, ID_CAP),
      summary: str(e.summary, SUMMARY_CAP) || "(fără titlu)",
      location: str(e.location, LOCATION_CAP) || null,
      start: startStr,
      end: endStr || startStr,
      all_day: typeof start.date === "string" && typeof start.dateTime !== "string",
      status: str(e.status, 32) || "confirmed",
    });
    // Plafon total: oprim înainte să depășim bugetul de ieșire.
    if (JSON.stringify(events).length > MAX_OUTPUT_CHARS) {
      events.pop();
      truncated = true;
      break;
    }
  }
  return {
    ok: true, tool: "calendar_list_events", classification: "confidential",
    memory: "not_persisted", events, truncated,
  };
}

// ─── Provider HTTP real (schelet; netestat live, fără credențiale) ───

export type FetchLike = (url: string, init: {
  method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal;
}) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export class HttpCalendarProvider implements CalendarProvider {
  constructor(private fetchFn: FetchLike = fetch as unknown as FetchLike) {}
  async listEvents(input: {
    calendar_id: string; time_min: string; time_max: string;
    max_results: number; access_token: string;
  }): Promise<unknown> {
    const params = new URLSearchParams({
      timeMin: input.time_min, timeMax: input.time_max,
      maxResults: String(input.max_results),
      singleEvents: "true", orderBy: "startTime",
      // Partial response: cerem doar câmpurile pe care le expunem.
      fields: "items(id,status,summary,location,start,end)",
    });
    const url = `${CALENDAR_API_BASE}/calendars/${encodeURIComponent(input.calendar_id)}/events?${params}`;
    const res = await this.fetchFn(url, {
      method: "GET",
      headers: { Authorization: `Bearer ${input.access_token}`, Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new ConnectorError("PROVIDER_ERROR", 502);
    return res.json();
  }
}

/** Schimb de tokenuri HTTP real (schelet live; în teste e fixture). */
export class HttpTokenExchanger implements TokenExchanger {
  constructor(
    private clientSecret: string | null,
    private fetchFn: FetchLike = fetch as unknown as FetchLike,
  ) {}
  private async post(form: Record<string, string>): Promise<TokenResponse> {
    const body = new URLSearchParams(form);
    if (this.clientSecret) body.set("client_secret", this.clientSecret);
    const res = await this.fetchFn(GOOGLE_TOKEN_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new ConnectorError("PROVIDER_ERROR", 502);
    return (await res.json()) as TokenResponse;
  }
  exchangeCode(input: { code: string; code_verifier: string; redirect_uri: string; client_id: string }) {
    return this.post({
      grant_type: "authorization_code", code: input.code,
      code_verifier: input.code_verifier, redirect_uri: input.redirect_uri,
      client_id: input.client_id,
    });
  }
  refresh(input: { refresh_token: string; client_id: string }) {
    return this.post({
      grant_type: "refresh_token", refresh_token: input.refresh_token,
      client_id: input.client_id,
    });
  }
}

// ─── Conectorul ───

export interface ConnectorConfig {
  client_id: string;
  provider: CalendarProvider;
  exchanger: TokenExchanger;
  vault?: TokenVault;
  log?: ConnectorLog;
  now?: () => number;
}

export class CalendarReadonlyConnector {
  private grants = new Map<string, CalendarGrant>();
  private states: OAuthStateStore;
  private vault: TokenVault;
  private log: ConnectorLog;
  private nowFn: () => number;

  constructor(private cfg: ConnectorConfig) {
    this.vault = cfg.vault ?? new InMemoryTokenVault();
    this.log = cfg.log ?? noopLog;
    this.nowFn = cfg.now ?? Date.now;
    this.states = new OAuthStateStore(this.nowFn);
  }

  /**
   * Pasul 1 OAuth: URL de consimțământ. Scope-ul e fixat în cod — nu
   * poate fi lărgit de apelant. Redirect doar loopback.
   */
  beginAuthorization(device: DeviceContext, redirectUri: string,
                     opts?: { allow_cloud?: boolean }): { url: string } {
    if (!isLoopbackRedirect(redirectUri)) throw new ConnectorError("VALIDATION", 400);
    const verifier = generateCodeVerifier();
    const state = this.states.issue({
      device_id: device.device_id, code_verifier: verifier,
      redirect_uri: redirectUri, allow_cloud: opts?.allow_cloud === true,
    });
    const params = new URLSearchParams({
      client_id: this.cfg.client_id,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: CALENDAR_READONLY_SCOPE,
      state,
      code_challenge: codeChallengeS256(verifier),
      code_challenge_method: "S256",
      access_type: "offline",
      prompt: "consent",
    });
    this.log("calendar.oauth.begin", { device_id: device.device_id });
    return { url: `${GOOGLE_AUTH_ENDPOINT}?${params}` };
  }

  /**
   * Pasul 2 OAuth: callback loopback. State-ul se consumă o singură
   * dată și e legat de device; scope-ul întors trebuie să fie EXACT cel
   * read-only, altfel refuz și nimic stocat.
   */
  async handleCallback(device: DeviceContext,
                       input: { code: unknown; state: unknown }): Promise<CalendarGrant> {
    if (typeof input.code !== "string" || !input.code || input.code.length > 2048
        || typeof input.state !== "string") {
      throw new ConnectorError("VALIDATION", 400);
    }
    const pending = this.states.consume(input.state, device.device_id);
    if (!pending) {
      this.log("calendar.oauth.state_rejected", { device_id: device.device_id });
      throw new ConnectorError("STATE_INVALID", 400);
    }
    const tokens = await this.cfg.exchanger.exchangeCode({
      code: input.code, code_verifier: pending.code_verifier,
      redirect_uri: pending.redirect_uri, client_id: this.cfg.client_id,
    });
    // Grantul poate fi apărut/revocat în timpul schimbului de cod.
    const grantInainte = this.grants.get(device.device_id);
    if (grantInainte?.revoked) {
      this.vault.delete(device.device_id);
      throw new ConnectorError("GRANT_REVOKED", 403);
    }
    this.assertExactScope(tokens);
    this.vault.put(device.device_id, {
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token ?? null,
      expires_at: this.nowFn() + tokens.expires_in * 1000,
      scope: CALENDAR_READONLY_SCOPE,
    });
    const grant: CalendarGrant = {
      device_id: device.device_id, provider: "google-calendar",
      scope: CALENDAR_READONLY_SCOPE, allow_cloud: pending.allow_cloud,
      granted_at: new Date(this.nowFn()).toISOString(), revoked: false,
    };
    this.grants.set(device.device_id, grant);
    this.log("calendar.grant.created", {
      device_id: device.device_id, allow_cloud: pending.allow_cloud ? 1 : 0,
    });
    return { ...grant };
  }

  private assertExactScope(tokens: TokenResponse): void {
    const scopes = typeof tokens.scope === "string"
      ? tokens.scope.split(/\s+/).filter(Boolean) : [];
    if (tokens.token_type?.toLowerCase() !== "bearer"
        || typeof tokens.access_token !== "string" || !tokens.access_token
        || !(tokens.expires_in > 0)
        || scopes.length !== 1 || scopes[0] !== CALENDAR_READONLY_SCOPE) {
      this.log("calendar.oauth.scope_rejected", { scope_count: scopes.length });
      throw new ConnectorError("SCOPE_REJECTED", 403);
    }
  }

  /** Revocare locală: grant + tokenuri șterse. Fără apel la provider. */
  revokeGrant(deviceId: string): boolean {
    const had = this.grants.delete(deviceId);
    this.vault.delete(deviceId);
    if (had) this.log("calendar.grant.revoked", { device_id: deviceId });
    return had;
  }

  status(device: DeviceContext): {
    ok: true; tool: "calendar_connector_status"; connected: boolean;
    scope: string; allow_cloud: boolean;
  } {
    const grant = this.grants.get(device.device_id);
    return {
      ok: true, tool: "calendar_connector_status",
      connected: !!grant && !grant.revoked && !!this.vault.get(device.device_id),
      scope: CALENDAR_READONLY_SCOPE, allow_cloud: grant?.allow_cloud ?? false,
    };
  }

  private requireGrant(device: DeviceContext): CalendarGrant {
    const grant = this.grants.get(device.device_id);
    if (!grant) {
      this.log("calendar.read.refused", { device_id: device.device_id, reason: "no_grant" });
      throw new ConnectorError("GRANT_REQUIRED", 403);
    }
    if (grant.revoked) throw new ConnectorError("GRANT_REVOKED", 403);
    if (device.scope === "cloud" && !grant.allow_cloud) {
      this.log("calendar.read.refused", { device_id: device.device_id, reason: "cloud" });
      throw new ConnectorError("CLOUD_NOT_ALLOWED", 403);
    }
    return grant;
  }

  private async accessToken(device: DeviceContext): Promise<string> {
    const stored = this.vault.get(device.device_id);
    if (!stored) throw new ConnectorError("GRANT_REQUIRED", 403);
    if (stored.expires_at > this.nowFn() + 30_000) return stored.access_token;
    if (!stored.refresh_token) throw new ConnectorError("TOKEN_EXPIRED", 403);
    const tokens = await this.cfg.exchanger.refresh({
      refresh_token: stored.refresh_token, client_id: this.cfg.client_id,
    });
    // Re-verificare după await: grantul poate fi revocat în timpul
    // refresh-ului. Dacă da: nu stocăm tokenul și nu atingem providerul.
    const grantDupa = this.grants.get(device.device_id);
    if (!grantDupa) {
      this.vault.delete(device.device_id);
      this.log("calendar.read.refused", { device_id: device.device_id, reason: "revoked_in_refresh" });
      throw new ConnectorError("GRANT_REQUIRED", 403);
    }
    if (grantDupa.revoked) {
      this.vault.delete(device.device_id);
      this.log("calendar.read.refused", { device_id: device.device_id, reason: "revoked_in_refresh" });
      throw new ConnectorError("GRANT_REVOKED", 403);
    }
    // Cloud fără allow_cloud (downgrade în timpul refresh) = refuz, fără vault.put.
    if (device.scope === "cloud" && !grantDupa.allow_cloud) {
      this.log("calendar.read.refused", { device_id: device.device_id, reason: "cloud" });
      throw new ConnectorError("CLOUD_NOT_ALLOWED", 403);
    }
    this.assertExactScope(tokens);
    const next: StoredTokens = {
      access_token: tokens.access_token,
      refresh_token: tokens.refresh_token ?? stored.refresh_token,
      expires_at: this.nowFn() + tokens.expires_in * 1000,
      scope: CALENDAR_READONLY_SCOPE,
    };
    this.vault.put(device.device_id, next);
    this.log("calendar.token.refreshed", { device_id: device.device_id });
    return next.access_token;
  }

  /**
   * Singurul punct de intrare pentru tool-uri. Ordinea porților:
   * tool cunoscut → payload allowlist → digest aprobat (dacă e dat) →
   * grant per device (+cloud) → token → apel provider. Orice refuz
   * dinainte de ultima poartă = 0 apeluri la provider.
   */
  async invokeTool(device: DeviceContext, tool: string, payload: unknown,
                   opts?: { approved_digest?: string }): Promise<ListEventsOut | ReturnType<CalendarReadonlyConnector["status"]>> {
    if (tool === "calendar_connector_status") {
      if (payload !== undefined && payload !== null
          && (typeof payload !== "object" || Object.keys(payload as object).length)) {
        throw new ConnectorError("VALIDATION", 400);
      }
      return this.status(device);
    }
    if (tool !== "calendar_list_events") {
      this.log("calendar.tool.rejected", { device_id: device.device_id });
      throw new ConnectorError("UNKNOWN_TOOL", 404);
    }
    const input = validateListPayload(payload);
    if (opts?.approved_digest !== undefined
        && opts.approved_digest !== payloadDigest(tool, input)) {
      this.log("calendar.read.refused", { device_id: device.device_id, reason: "digest" });
      throw new ConnectorError("DIGEST_MISMATCH", 409);
    }
    this.requireGrant(device);
    const token = await this.accessToken(device);
    let raw: unknown;
    try {
      raw = await this.cfg.provider.listEvents({ ...input, access_token: token });
    } catch (e) {
      if (e instanceof ConnectorError) throw e;
      this.log("calendar.provider.error", { device_id: device.device_id });
      throw new ConnectorError("PROVIDER_ERROR", 502);
    }
    const out = mapProviderEvents(raw, input.max_results);
    this.log("calendar.read.ok", {
      device_id: device.device_id, events: out.events.length,
      truncated: out.truncated ? 1 : 0,
    });
    return out;
  }
}
