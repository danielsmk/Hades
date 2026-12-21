import { CALENDAR_READONLY_SCOPE, CalendarReadonlyConnector, ConnectorError } from "../src/connector-calendar.ts";
import { verificaLink } from "../src/link-check.ts";
import { verifica, egal, raport } from "./harness.ts";

// 1. Revoke în timpul refresh-ului (race): 0 apeluri provider, token neresuscitat
let providerCalls = 0;
let conn!: CalendarReadonlyConnector;
let now = Date.parse("2026-12-20T12:00:00Z");
const device = { device_id: "dev-1", scope: "local" as const };
conn = new CalendarReadonlyConnector({
  client_id: "fixture",
  provider: { async listEvents() { providerCalls++; return { items: [] }; } },
  exchanger: {
    async exchangeCode() { return { access_token: "A1", refresh_token: "R1", expires_in: 60, scope: CALENDAR_READONLY_SCOPE, token_type: "Bearer" }; },
    async refresh() {
      conn.revokeGrant("dev-1"); // revoke concurrent, în mijlocul refresh-ului
      return { access_token: "A2", expires_in: 3600, scope: CALENDAR_READONLY_SCOPE, token_type: "Bearer" };
    },
  },
  log: () => {}, now: () => now,
} as never);
const { url } = conn.beginAuthorization(device, "http://127.0.0.1:8917/cb");
await conn.handleCallback(device, { code: "C", state: new URL(url).searchParams.get("state")! });
now += 120_000; // token expirat -> refresh
let cod = "";
try {
  await conn.invokeTool(device, "calendar_list_events",
    { time_min: "2026-12-21T00:00:00Z", time_max: "2026-12-22T00:00:00Z" });
} catch (e) { cod = e instanceof ConnectorError ? e.code : "ALTUL"; }
verifica(cod === "GRANT_REVOKED" || cod === "GRANT_REQUIRED", `revoke în refresh refuzat (cod=${cod})`);
egal(providerCalls, 0, "0 apeluri provider după revoke în refresh");
egal(conn.status(device).connected, false, "tokenul nu e resuscitat după revoke");

// 2. Redirect spre același domeniu dar cu secret în query final = neverificat
let r = await verificaLink("https://exemplu.ro/pagina", {
  fetchFn: async () => ({ status: 200, urlFinal: "https://exemplu.ro/pagina?api_key=SECRET123" }),
});
egal(r.stare, "neverificat", "secret în query după redirect = neverificat");
verifica(!JSON.stringify(r).includes("SECRET123"), "secretul final nu e ecou");
// Query benign după redirect rămâne viu
r = await verificaLink("https://exemplu.ro/pagina", {
  fetchFn: async () => ({ status: 200, urlFinal: "https://exemplu.ro/pagina?utm_source=x&page=2" }),
});
egal(r.stare, "viu", "query benign după redirect = viu");
raport("pi13-calendar-link");
