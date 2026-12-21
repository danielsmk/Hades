#!/usr/bin/env bun
/**
 * Held-out rutare intenție RO (reparație 2026-12-20): aplicație pe
 * telefon ≠ site web. Cazul exact al lui Lord + 23 fraze; dovadă live pe
 * core izolat că fraza exactă nu cheamă web/model și naște propunere
 * hands open_app prin gate (pachet rezolvat, digest, revalidare).
 */
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { classifyIntent } from "../src/intent.ts";
import { MeowCore } from "../src/core.ts";
import { startServer } from "../src/server.ts";

let passed = 0, failed = 0;
const check = (name: string, cond: boolean, detail = "") => {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${detail}`); }
};

const cases: Array<[string, string]> = [
  // app explicit
  ["întra pe aplicația deepseek", "app"],               // cazul exact Lord
  ["deschide aplicația WhatsApp", "app"],
  ["pornește aplicația Spotify", "app"],
  ["deschide Telegram pe telefon", "app"],
  ["în aplicația Instagram verifică mesajele", "app"],
  ["lansează aplicația ChatGPT", "app"],
  ["deschide aplicația bancară", "app"],                // pachet necunoscut, tot app
  ["intră în aplicația Claude", "app"],
  // web explicit
  ["deschide site-ul deepseek", "web"],
  ["citește pagina https://deepseek.com", "web"],
  ["caută pe web știri despre DeepSeek", "web"],
  ["deschide https://www.youtube.com", "web"],
  ["caută pe Google vremea în Berlin", "web"],
  ["intră pe site-ul WhatsApp", "web"],
  // „deschide X” = aplicație determinist (2026-12-20 seara)
  ["deschide DeepSeek", "app"],
  ["intră pe WhatsApp", "app"],
  ["pornește Spotify", "app"],
  ["deschide muse", "app"],
  ["deschide aplicația notițe", "app"],
  // nume singur = ambiguu, întrebare scurtă
  ["muse", "ambiguous"],
  ["deepseek", "ambiguous"],
  // none: misiuni normale
  ["listează fișierele din sandbox", "none"],
  ["amintește-mi mâine de raport", "none"],
  ["ce vreme e azi", "none"],
  ["scrie un rezumat despre agenți", "none"],
  ["deschide fișierul nota.txt", "none"],
  ["verifică statusul core-ului", "none"],
];
for (const [phrase, expected] of cases) {
  const got = classifyIntent(phrase);
  check(`„${phrase}” → ${expected}`, got.kind === expected, `got ${got.kind}`);
}
const exact = classifyIntent("întra pe aplicația deepseek");
check("caz exact: pachet com.deepseek.chat rezolvat",
  exact.packageName === "com.deepseek.chat", JSON.stringify(exact));

// ─── Dovadă live: core izolat, fraza exactă ───
const dataDir = mkdtempSync(join(tmpdir(), "meow-intent-"));
const sandboxDir = join(dataDir, "sandbox");
mkdirSync(sandboxDir, { recursive: true });
const core = new MeowCore({
  dataDir, sandboxDir, modelBaseUrl: "http://127.0.0.1:9/v1",
  model: "heretic-9b", forceMock: true, approvalTimeoutMs: 60_000,
});
await core.probeModel();
const server = startServer(core, "127.0.0.1", 0);
const base = `http://127.0.0.1:${server.port}`;
const pairCode = readFileSync(join(dataDir, "pairing-code.txt"), "utf8").trim();
const pairBody = await (await fetch(`${base}/pair`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ code: pairCode, name: "intent-test", scope: "local" }),
})).json() as any;
const auth = { "x-hades-token": pairBody.token as string, "content-type": "application/json" };
const post = async (p: string, body: unknown) => {
  const r = await fetch(base + p, { method: "POST", headers: auth, body: JSON.stringify(body) });
  return { http: r.status, body: await r.json() as any };
};
const get = async (p: string) => (await (await fetch(base + p, { headers: auth })).json()) as any;
const waitDone = async () => {
  for (let i = 0; i < 50; i++) {
    const st = await get("/status");
    if (st.mission_state === "done") return st;
    await new Promise((r) => setTimeout(r, 100));
  }
  return get("/status");
};

const t0 = Date.now();
await post("/mission", { text: "întra pe aplicația deepseek" });
const st = await waitDone();
const elapsed = Date.now() - t0;
check("fraza exactă: răspuns intent_routed, fără model/web",
  st.last_result?.stopReason === "intent_routed", JSON.stringify(st.last_result));
check("fraza exactă: rapid (<5s, nu 43s)", elapsed < 5000, `${elapsed}ms`);
check("răspunsul spune aplicație, nu site",
  /aplicația deepseek pe telefon, nu site-ul/i.test(st.last_result?.text ?? ""),
  st.last_result?.text);
const approvals = core.pendingApprovals();
const openApp = approvals.find((a) => a.tool === "device_action");
check("propunere hands open_app prin gate există", !!openApp, JSON.stringify(approvals.map(a=>a.tool)));
check("propunerea leagă pachetul exact com.deepseek.chat",
  openApp?.args?.package_name === "com.deepseek.chat"
  && openApp?.args?.action === "open_app"
  && openApp?.args?.payload_text === "com.deepseek.chat",
  JSON.stringify(openApp?.args));
check("cardul arată destinatar+efect+pachet (digest)",
  /Destinatar: deepseek/.test(openApp?.text ?? "")
  && /Efect: deschide aplicația/.test(openApp?.text ?? "")
  && /Aplicație: com\.deepseek\.chat/.test(openApp?.text ?? ""),
  openApp?.text);
const events = readFileSync(join(dataDir, "events.jsonl"), "utf8");
check("0 evenimente web:fetch/web:search", !/web:fetch|web:search/.test(events));
check("eveniment intent:routed cu web_called=false",
  /intent:routed/.test(events) && /"web_called":false/.test(events));

// Ambiguu → întrebare, fără propunere nouă, fără web
const before = core.pendingApprovals().length;
await post("/mission", { text: "deepseek" });
const st2 = await waitDone();
check("ambiguu: întrebare scurtă aplicație vs site",
  /aplicația .* sau la site-ul/i.test(st2.last_result?.text ?? ""), st2.last_result?.text);
check("ambiguu: nicio propunere nouă", core.pendingApprovals().length === before);

// Aprobare open_app → pending_device pentru telefon (execuție în app)
if (openApp) {
  const detail = await get(`/approvals/${openApp.id}`);
  const dec = await post(`/approvals/${openApp.id}`, { digest: detail.digest, decision: "approve" });
  check("aprobare digest ok", dec.http === 200, JSON.stringify(dec.body));
  const pending = core.pendingDeviceActions(String(openApp.args?.device_id ?? ""));
  check("acțiunea aprobată așteaptă device-ul țintă",
    pending.some((a) => a.id === openApp.id && a.args?.action === "open_app"));
}

// ─── Inventar real device: etichete, nu nume de pachet ───
// Fixture ca pe S20: Muse = com.facebook.aura, notițe = Samsung Notes.
const inv = await post("/device/apps", { apps: [
  { label: "Muse", package_name: "com.facebook.aura" },
  { label: "Samsung Notes", package_name: "com.samsung.android.app.notes" },
  { label: "DeepSeek", package_name: "com.deepseek.chat" },
]});
check("inventar acceptat", inv.http === 200 && inv.body.apps === 3, JSON.stringify(inv.body));

await post("/mission", { text: "deschide muse" });
const stM = await waitDone();
check("deschide muse → propunere gate com.facebook.aura (etichetă reală)",
  /com\.facebook\.aura/.test(stM.last_result?.text ?? "")
  && !/nu pot deschide/i.test(stM.last_result?.text ?? ""), stM.last_result?.text);
check("propunerea muse leagă pachetul aura",
  core.pendingApprovals().some((a) => a.args?.package_name === "com.facebook.aura"));

await post("/mission", { text: "deschide aplicația notițe" });
const stN = await waitDone();
check("notițe rezolvă din inventar la Samsung Notes",
  /Samsung Notes/.test(stN.last_result?.text ?? "")
  && core.pendingApprovals().some(
    (a) => a.args?.package_name === "com.samsung.android.app.notes"),
  stN.last_result?.text);

await post("/mission", { text: "deschide aplicația inexistenta123" });
const stX = await waitDone();
check("neinstalată → cinstit, cu alternativă Play Store, fără refuz generic",
  /nu e instalată pe/.test(stX.last_result?.text ?? "")
  && /Play Store/.test(stX.last_result?.text ?? "")
  && !/nu pot deschide aplicații/i.test(stX.last_result?.text ?? ""),
  stX.last_result?.text);

console.log(`\nintent: ${passed}/${passed + failed}`);
server.stop(true);
core.close?.();
process.exit(failed ? 1 : 0);
