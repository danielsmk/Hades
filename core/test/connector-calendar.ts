// Conector Calendar read-only (felia 3): fixture-uri, 0 rețea, 0 credențiale.
// Dovadă: 0 endpoint-uri mutabile, 0 apeluri provider pe payload alterat /
// fără grant, plafoane de ieșire, 0 token/text în loguri, 0 memorie.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  CALENDAR_READONLY_SCOPE, CONNECTOR_ROUTES, CONNECTOR_TOOLS,
  CalendarReadonlyConnector, ConnectorError, HttpCalendarProvider,
  HttpTokenExchanger, codeChallengeS256, connectorManifest,
  generateCodeVerifier, isLoopbackRedirect, payloadDigest,
  validateListPayload,
  type CalendarProvider, type DeviceContext, type TokenExchanger,
  type TokenResponse,
} from "../src/connector-calendar.ts";

let passed = 0, failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log("  ok", name); }
  else { failed++; console.log("  FAIL", name); }
}
async function rejects(name: string, code: string, fn: () => Promise<unknown>) {
  try { await fn(); check(name, false); }
  catch (e) { check(name, e instanceof ConnectorError && e.code === code); }
}

const ACCESS = "FIXTURE-ACCESS-TOKEN-MARKER";
const REFRESH = "FIXTURE-REFRESH-TOKEN-MARKER";
const DESC = "FIXTURE-DESCRIPTION-MARKER";
const EMAIL = "fixture-attendee@example.invalid";
const SUMMARY = "FIXTURE-SUMMARY-MARKER";
const logs: string[] = [];
const log = (event: string, fields: Record<string, number | string>) =>
  logs.push(event + " " + JSON.stringify(fields));

const local: DeviceContext = { device_id: "dev-local", scope: "local" };
const cloud: DeviceContext = { device_id: "dev-cloud", scope: "cloud" };
const other: DeviceContext = { device_id: "dev-other", scope: "local" };
const WINDOW = { time_min: "2026-12-21T00:00:00Z", time_max: "2026-12-22T00:00:00Z" };

function fixtureEvents(n: number) {
  return {
    items: Array.from({ length: n }, (_, i) => ({
      id: `ev-${i}`,
      summary: `${SUMMARY} ${"x".repeat(500)}`,
      location: "L".repeat(500),
      description: DESC,
      organizer: { email: EMAIL },
      attendees: [{ email: EMAIL, displayName: "Fixture Person" }],
      htmlLink: "https://calendar.example.invalid/event?eid=FIXTURE",
      status: "confirmed",
      start: { dateTime: "2026-12-21T09:00:00+01:00" },
      end: { dateTime: "2026-12-21T10:00:00+01:00" },
    })),
  };
}

interface Rig {
  conn: CalendarReadonlyConnector;
  providerCalls: Array<Record<string, unknown>>;
  exchangeCalls: number;
  refreshCalls: number;
  setNow(ms: number): void;
}
function makeRig(opts?: {
  providerRaw?: unknown; providerThrows?: boolean;
  tokenScope?: string; refreshScope?: string; expiresIn?: number;
  withRefresh?: boolean;
}): Rig {
  let now = Date.parse("2026-12-20T12:00:00Z");
  const rig: Rig = {
    conn: null as unknown as CalendarReadonlyConnector,
    providerCalls: [], exchangeCalls: 0, refreshCalls: 0,
    setNow(ms) { now = ms; },
  };
  const provider: CalendarProvider = {
    async listEvents(input) {
      rig.providerCalls.push({ ...input });
      if (opts?.providerThrows) throw new Error(`boom ${ACCESS} ${DESC}`);
      return opts?.providerRaw ?? fixtureEvents(3);
    },
  };
  const exchanger: TokenExchanger = {
    async exchangeCode(): Promise<TokenResponse> {
      rig.exchangeCalls++;
      return {
        access_token: ACCESS, expires_in: opts?.expiresIn ?? 3600,
        scope: opts?.tokenScope ?? CALENDAR_READONLY_SCOPE, token_type: "Bearer",
        ...(opts?.withRefresh === false ? {} : { refresh_token: REFRESH }),
      };
    },
    async refresh(): Promise<TokenResponse> {
      rig.refreshCalls++;
      return {
        access_token: ACCESS + "-2", expires_in: 3600,
        scope: opts?.refreshScope ?? CALENDAR_READONLY_SCOPE, token_type: "Bearer",
      };
    },
  };
  rig.conn = new CalendarReadonlyConnector({
    client_id: "fixture-client-id", provider, exchanger, log, now: () => now,
  });
  return rig;
}
async function grant(rig: Rig, device: DeviceContext, allowCloud = false) {
  const { url } = rig.conn.beginAuthorization(
    device, "http://127.0.0.1:8917/oauth/callback", { allow_cloud: allowCloud });
  const state = new URL(url).searchParams.get("state")!;
  return rig.conn.handleCallback(device, { code: "FIXTURE-CODE-MARKER", state });
}

// ─── 1. Manifest: enumerare completă, 0 mutații ───
const manifest = connectorManifest();
check("manifest: toate intrările mutates_provider_data=false",
  manifest.every((m) => m.mutates_provider_data === false));
check("manifest: endpoint-uri de date doar GET",
  manifest.filter((m) => m.kind === "provider_data").every((m) => m.method === "GET"));
check("manifest: un singur endpoint de date (events.list)",
  manifest.filter((m) => m.kind === "provider_data").length === 1);
check("manifest: POST doar pe endpointul OAuth de token",
  manifest.filter((m) => m.method !== "GET")
    .every((m) => m.kind === "oauth_control"
      && m.target === "https://oauth2.googleapis.com/token"));
check("manifest: niciun verb de mutație în nume",
  manifest.every((m) => !/create|insert|update|delete|patch|move|send|write/i.test(m.name)));
check("rute HTTP montate: 0 (modul izolat)", CONNECTOR_ROUTES.length === 0);
check("tool-uri: exact 2, ambele de citire",
  CONNECTOR_TOOLS.length === 2
  && CONNECTOR_TOOLS.every((t) => /list|status/.test(t)));
check("scope exact read-only",
  CALENDAR_READONLY_SCOPE === "https://www.googleapis.com/auth/calendar.events.readonly");

// Scanare sursă: nicio cale de mutație / memorie / disc ascunsă în modul.
const src = readFileSync(join(import.meta.dir, "../src/connector-calendar.ts"), "utf8");
check("sursă: 0 metode PUT/PATCH/DELETE",
  !/"(PUT|PATCH|DELETE)"/.test(src));
check("sursă: 0 apeluri events.insert/update/delete/patch/move",
  !/events\.(insert|update|delete|patch|move)/.test(src) && !src.includes("sendUpdates"));
check("sursă: 0 import memorie, 0 propose, 0 scriere pe disc",
  !src.includes('from "./memory') && !/propose/i.test(src.replace(/proposal-first/g, ""))
  && !src.includes("writeFile"));

// ─── 2. PKCE + URL de autorizare + loopback ───
const verifier = generateCodeVerifier();
check("PKCE verifier 43–128 caractere unreserved",
  verifier.length >= 43 && verifier.length <= 128 && /^[A-Za-z0-9\-._~]+$/.test(verifier));
check("PKCE S256 vector RFC 7636",
  codeChallengeS256("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk")
    === "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM");
check("loopback acceptat", isLoopbackRedirect("http://127.0.0.1:8917/cb")
  && isLoopbackRedirect("http://localhost/cb"));
check("non-loopback respins", !isLoopbackRedirect("https://evil.example/cb")
  && !isLoopbackRedirect("http://192.168.1.5/cb")
  && !isLoopbackRedirect("http://127.0.0.1/cb?next=https://evil.example"));

{
  const rig = makeRig();
  const { url } = rig.conn.beginAuthorization(local, "http://127.0.0.1:8917/oauth/callback");
  const u = new URL(url);
  check("auth URL: host Google, response_type=code",
    u.origin === "https://accounts.google.com"
    && u.searchParams.get("response_type") === "code");
  check("auth URL: scope unic exact read-only",
    u.searchParams.get("scope") === CALENDAR_READONLY_SCOPE);
  check("auth URL: PKCE S256 + state prezent",
    u.searchParams.get("code_challenge_method") === "S256"
    && (u.searchParams.get("code_challenge") ?? "").length === 43
    && (u.searchParams.get("state") ?? "").length >= 32);
  await rejects("redirect non-loopback respins la begin", "VALIDATION",
    async () => rig.conn.beginAuthorization(local, "https://evil.example/cb"));
}

// ─── 3. State one-time, legat de device, cu TTL ───
{
  const rig = makeRig();
  const { url } = rig.conn.beginAuthorization(local, "http://127.0.0.1:8917/cb");
  const state = new URL(url).searchParams.get("state")!;
  await rejects("state folosit de alt device = respins", "STATE_INVALID",
    () => rig.conn.handleCallback(other, { code: "x", state }));
  check("state respins: 0 schimburi de token", rig.exchangeCalls === 0);
  // Consumat chiar și la eșec de device: nici owner-ul nu-l mai poate folosi.
  await rejects("state consumat one-time (replay owner)", "STATE_INVALID",
    () => rig.conn.handleCallback(local, { code: "x", state }));

  const g = await grant(rig, local);
  check("grant creat per device, fără token în obiectul întors",
    g.device_id === "dev-local" && !JSON.stringify(g).includes(ACCESS)
    && !JSON.stringify(g).includes(REFRESH));

  const rig2 = makeRig();
  const begin = rig2.conn.beginAuthorization(local, "http://127.0.0.1:8917/cb");
  const st2 = new URL(begin.url).searchParams.get("state")!;
  rig2.setNow(Date.parse("2026-12-20T12:00:00Z") + 11 * 60_000);
  await rejects("state expirat (TTL 10 min) respins", "STATE_INVALID",
    () => rig2.conn.handleCallback(local, { code: "x", state: st2 }));
  check("state expirat: 0 schimburi de token", rig2.exchangeCalls === 0);
}

// ─── 4. Scope lărgit de provider = refuz, nimic stocat ───
for (const badScope of [
  "https://www.googleapis.com/auth/calendar",
  `${CALENDAR_READONLY_SCOPE} https://www.googleapis.com/auth/calendar.events`,
  "https://www.googleapis.com/auth/gmail.readonly",
]) {
  const rig = makeRig({ tokenScope: badScope });
  await rejects(`scope respins: ${badScope.split("/").pop()}`, "SCOPE_REJECTED",
    () => grant(rig, local));
  const st = await rig.conn.invokeTool(local, "calendar_connector_status", {});
  check("  nimic stocat după scope respins",
    "connected" in st && st.connected === false && rig.providerCalls.length === 0);
}

// ─── 5. Grant per device; cloud fără grant / fără allow_cloud = refuz ───
{
  const rig = makeRig();
  await rejects("local fără grant = refuz", "GRANT_REQUIRED",
    () => rig.conn.invokeTool(local, "calendar_list_events", WINDOW));
  await rejects("cloud fără grant = refuz", "GRANT_REQUIRED",
    () => rig.conn.invokeTool(cloud, "calendar_list_events", WINDOW));
  check("fără grant: 0 apeluri provider", rig.providerCalls.length === 0);

  await grant(rig, local);
  await rejects("grantul altui device nu ajută", "GRANT_REQUIRED",
    () => rig.conn.invokeTool(other, "calendar_list_events", WINDOW));
  const out = await rig.conn.invokeTool(local, "calendar_list_events", WINDOW);
  check("local cu grant: citire ok", "events" in out && out.events.length === 3);
  check("1 apel provider, cu tokenul din vault",
    rig.providerCalls.length === 1 && rig.providerCalls[0]!.access_token === ACCESS);

  await grant(rig, cloud, false);
  await rejects("cloud cu grant dar fără allow_cloud = refuz", "CLOUD_NOT_ALLOWED",
    () => rig.conn.invokeTool(cloud, "calendar_list_events", WINDOW));
  check("cloud refuzat: tot 1 apel provider", rig.providerCalls.length === 1);

  const rig2 = makeRig();
  await grant(rig2, cloud, true);
  const out2 = await rig2.conn.invokeTool(cloud, "calendar_list_events", WINDOW);
  check("cloud cu allow_cloud explicit: citire ok",
    "events" in out2 && out2.events.length === 3);

  rig.conn.revokeGrant(local.device_id);
  await rejects("după revocare locală = refuz", "GRANT_REQUIRED",
    () => rig.conn.invokeTool(local, "calendar_list_events", WINDOW));
}

// ─── 6. Payload alterat / tool mutabil: respins ÎNAINTE de provider ───
{
  const rig = makeRig();
  await grant(rig, local);
  const badPayloads: Array<[string, unknown]> = [
    ["cheie sendUpdates", { ...WINDOW, sendUpdates: "all" }],
    ["cheie attendees", { ...WINDOW, attendees: [{ email: EMAIL }] }],
    ["cheie method override", { ...WINDOW, method: "DELETE" }],
    ["cheie page_token", { ...WINDOW, page_token: "x" }],
    ["max_results peste plafon", { ...WINDOW, max_results: 100 }],
    ["max_results neîntreg", { ...WINDOW, max_results: 2.5 }],
    ["fereastră 60 zile", { time_min: "2026-12-01T00:00:00Z", time_max: "2027-01-30T00:00:00Z" }],
    ["fereastră inversată", { time_min: WINDOW.time_max, time_max: WINDOW.time_min }],
    ["calendar_id traversal", { ...WINDOW, calendar_id: "../primary" }],
    ["calendar_id cu slash", { ...WINDOW, calendar_id: "a/b" }],
    ["time_min ne-string", { time_min: 123, time_max: WINDOW.time_max }],
    ["payload array", [WINDOW]],
    ["payload null", null],
  ];
  for (const [name, payload] of badPayloads) {
    await rejects(`payload alterat respins: ${name}`, "VALIDATION",
      () => rig.conn.invokeTool(local, "calendar_list_events", payload));
  }
  for (const tool of ["calendar_create_event", "calendar_delete_event",
                      "calendar_update_event", "gmail_send", "calendar_list_events2"]) {
    await rejects(`tool necunoscut/mutabil respins: ${tool}`, "UNKNOWN_TOOL",
      () => rig.conn.invokeTool(local, tool, WINDOW));
  }
  check("payload/tool alterat: 0 apeluri provider", rig.providerCalls.length === 0);

  // Digest legat de aprobare: payload schimbat după aprobare = refuz.
  const approved = payloadDigest("calendar_list_events", validateListPayload(WINDOW));
  await rejects("payload alterat după aprobare (digest) respins", "DIGEST_MISMATCH",
    () => rig.conn.invokeTool(local, "calendar_list_events",
      { ...WINDOW, time_max: "2026-12-23T00:00:00Z" }, { approved_digest: approved }));
  check("digest mismatch: tot 0 apeluri provider", rig.providerCalls.length === 0);
  const okOut = await rig.conn.invokeTool(local, "calendar_list_events", WINDOW,
    { approved_digest: approved });
  check("payload exact aprobat: trece", "events" in okOut && rig.providerCalls.length === 1);
}

// ─── 7. Plafoane + minimizare la ieșire ───
{
  const rig = makeRig({ providerRaw: fixtureEvents(100) });
  await grant(rig, local);
  const out = await rig.conn.invokeTool(local, "calendar_list_events", WINDOW);
  if (!("events" in out)) throw new Error("shape");
  check("plafon 25 evenimente din 100", out.events.length <= 25 && out.truncated);
  check("summary/location trunchiate la 120",
    out.events.every((e) => e.summary.length <= 120 && (e.location ?? "").length <= 120));
  check("ieșire totală ≤8000 caractere", JSON.stringify(out.events).length <= 8000);
  const json = JSON.stringify(out);
  check("0 description/organizer/attendees/htmlLink în ieșire",
    !json.includes(DESC) && !json.includes(EMAIL) && !json.includes("htmlLink")
    && !json.includes("Fixture Person"));
  check("0 token în ieșire", !json.includes(ACCESS) && !json.includes(REFRESH));
  check("marcat confidential + not_persisted (0 memorie automată)",
    out.classification === "confidential" && out.memory === "not_persisted");

  const rig2 = makeRig({ providerRaw: { items: [
    { id: "a", start: { date: "2026-12-25" }, end: { date: "2026-12-26" } },
    { id: "b", summary: "Fără start" },
    "gunoi", null,
    { id: "c", summary: "Normal", start: { dateTime: "2026-12-21T09:00:00Z" },
      end: { dateTime: "2026-12-21T10:00:00Z" } },
  ] } });
  await grant(rig2, local);
  const out2 = await rig2.conn.invokeTool(local, "calendar_list_events", WINDOW);
  check("all-day detectat, fără titlu = fallback, itemi malformați săriți",
    "events" in out2 && out2.events.length === 2
    && out2.events[0]!.all_day && out2.events[0]!.summary === "(fără titlu)");

  const rig3 = makeRig({ providerRaw: { items: "nu-e-array" } });
  await grant(rig3, local);
  await rejects("răspuns provider malformat = PROVIDER_SHAPE", "PROVIDER_SHAPE",
    () => rig3.conn.invokeTool(local, "calendar_list_events", WINDOW));

  const rig4 = makeRig({ providerThrows: true });
  await grant(rig4, local);
  try {
    await rig4.conn.invokeTool(local, "calendar_list_events", WINDOW);
    check("eroare provider mapată curat", false);
  } catch (e) {
    check("eroare provider mapată curat (0 marker în mesaj)",
      e instanceof ConnectorError && e.code === "PROVIDER_ERROR"
      && !e.message.includes(ACCESS) && !e.message.includes(DESC));
  }
}

// ─── 8. Refresh token: expirare, rotație, scope lărgit la refresh ───
{
  const rig = makeRig({ expiresIn: 60 });
  await grant(rig, local);
  rig.setNow(Date.parse("2026-12-20T12:00:00Z") + 120_000);
  await rig.conn.invokeTool(local, "calendar_list_events", WINDOW);
  check("token expirat → refresh, providerul vede tokenul nou",
    rig.refreshCalls === 1 && rig.providerCalls[0]!.access_token === ACCESS + "-2");

  const rig2 = makeRig({ expiresIn: 60, withRefresh: false });
  await grant(rig2, local);
  rig2.setNow(Date.parse("2026-12-20T12:00:00Z") + 120_000);
  await rejects("expirat fără refresh = TOKEN_EXPIRED", "TOKEN_EXPIRED",
    () => rig2.conn.invokeTool(local, "calendar_list_events", WINDOW));
  check("token expirat: 0 apeluri provider", rig2.providerCalls.length === 0);

  const rig3 = makeRig({ expiresIn: 60,
    refreshScope: "https://www.googleapis.com/auth/calendar" });
  await grant(rig3, local);
  rig3.setNow(Date.parse("2026-12-20T12:00:00Z") + 120_000);
  await rejects("scope lărgit la refresh = respins", "SCOPE_REJECTED",
    () => rig3.conn.invokeTool(local, "calendar_list_events", WINDOW));
  check("refresh respins: 0 apeluri provider", rig3.providerCalls.length === 0);
}

// ─── 9. Provider HTTP (stub fetch): doar GET, parametri allowlist ───
{
  const seen: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
  const http = new HttpCalendarProvider(async (url, init) => {
    seen.push({ url, method: init.method, headers: init.headers });
    return { ok: true, status: 200, json: async () => fixtureEvents(1) };
  });
  await http.listEvents({ calendar_id: "primary", ...WINDOW, max_results: 5,
    access_token: ACCESS });
  const u = new URL(seen[0]!.url);
  check("HTTP provider: GET pe events.list",
    seen[0]!.method === "GET"
    && u.origin + u.pathname
      === "https://www.googleapis.com/calendar/v3/calendars/primary/events");
  check("HTTP provider: parametri allowlist, fields fără description/attendees",
    [...u.searchParams.keys()].sort().join(",")
      === "fields,maxResults,orderBy,singleEvents,timeMax,timeMin"
    && !(u.searchParams.get("fields") ?? "").includes("description")
    && !(u.searchParams.get("fields") ?? "").includes("attendees"));
  check("HTTP provider: Authorization Bearer prezent",
    seen[0]!.headers.Authorization === `Bearer ${ACCESS}`);

  const seen2: Array<{ url: string; method: string; body?: string }> = [];
  const exchanger = new HttpTokenExchanger(null, async (url, init) => {
    seen2.push({ url, method: init.method, body: init.body });
    return { ok: true, status: 200, json: async () => ({
      access_token: ACCESS, expires_in: 3600,
      scope: CALENDAR_READONLY_SCOPE, token_type: "Bearer" }) };
  });
  await exchanger.exchangeCode({ code: "c", code_verifier: "v",
    redirect_uri: "http://127.0.0.1:8917/cb", client_id: "fixture" });
  const form = new URLSearchParams(seen2[0]!.body);
  check("HTTP exchanger: POST doar pe token endpoint, PKCE verifier trimis",
    seen2[0]!.method === "POST"
    && seen2[0]!.url === "https://oauth2.googleapis.com/token"
    && form.get("grant_type") === "authorization_code"
    && form.get("code_verifier") === "v" && !form.has("scope"));
}

// ─── 10. Loguri curate pe toate căile de mai sus ───
const allLogs = logs.join("\n");
check("loguri: 0 token/cod/summary/description/email",
  ![ACCESS, REFRESH, "FIXTURE-CODE-MARKER", SUMMARY, DESC, EMAIL]
    .some((m) => allLogs.includes(m)));
check("loguri: există evenimente de audit (contoare/coduri)",
  logs.some((l) => l.startsWith("calendar.read.ok"))
  && logs.some((l) => l.startsWith("calendar.read.refused")));

console.log(`connector-calendar: ${passed}/${passed + failed}`);
if (failed) process.exit(1);
