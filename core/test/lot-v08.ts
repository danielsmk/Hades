#!/usr/bin/env bun
/**
 * Lot v0.8: web cu poartă (search/fetch SSRF), artefacte, identitate/setări
 * prin poartă, GitHub read-only. Rețeaua externă e falsă (fetch injectat);
 * dovada live pe PC vine separat, cu misiune reală.
 */
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MeowCore } from "../src/core.ts";
import { startServer } from "../src/server.ts";

const dataDir = mkdtempSync(join(tmpdir(), "meow-v08-"));
const sandboxDir = join(dataDir, "sandbox");
mkdirSync(sandboxDir, { recursive: true });

// Fetch fals: DDG HTML pentru search, pagină pentru fetch, GitHub API.
const fakeFetch = (async (url: string) => {
  const u = String(url);
  if (u.includes("duckduckgo")) {
    return new Response(`<html><body>
      <a class="result__a" href="https://example.com/hades">Hades core</a>
      <a class="result__snippet">Un runtime suveran.</a></body></html>`,
      { status: 200, headers: { "content-type": "text/html" } });
  }
  if (u.includes("api.github.com")) {
    return Response.json({ items: [{
      full_name: "danielsmk/MeoW", html_url: "https://github.com/danielsmk/MeoW",
      description: "Fork nanoMuse", stargazers_count: 1, language: "TypeScript",
    }] });
  }
  if (u.includes("example.com")) {
    return new Response(`<html><head><title>Pagina Exemplu</title></head>
      <body><h1>Salut</h1><p>Conținut citabil.</p><script>alert(1)</script></body></html>`,
      { status: 200, headers: { "content-type": "text/html" } });
  }
  return new Response("nope", { status: 404 });
}) as typeof fetch;

const core = new MeowCore({
  dataDir, sandboxDir, modelBaseUrl: "http://127.0.0.1:9/v1",
  model: "heretic-9b", forceMock: true, approvalTimeoutMs: 60_000,
  webFetchFn: fakeFetch,
  webResolveDns: async () => ["93.184.216.34"],
});
await core.probeModel();
const server = startServer(core, "127.0.0.1", 0);
const base = `http://127.0.0.1:${server.port}`;
const pairCode = readFileSync(join(dataDir, "pairing-code.txt"), "utf8").trim();
const pairBody = await (await fetch(`${base}/pair`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ code: pairCode, name: "v08", scope: "local" }),
})).json() as any;
const auth = { "x-hades-token": pairBody.token as string, "content-type": "application/json" };

let passed = 0, failed = 0;
const check = (name: string, cond: boolean, detail = "") => {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${detail}`); }
};
const get = async (p: string) => (await (await fetch(base + p, { headers: auth })).json()) as any;
const post = async (p: string, body: unknown) => {
  const r = await fetch(base + p, { method: "POST", headers: auth, body: JSON.stringify(body) });
  return { http: r.status, body: await r.json() as any };
};
async function missionAndApprove(text: string) {
  await post("/mission", { text });
  for (let i = 0; i < 100; i++) {
    const s = await get("/status");
    const ap = s.approvals?.[0];
    if (ap) {
      const detail = await get(`/approvals/${ap.id}`);
      await post(`/approvals/${ap.id}`, { digest: detail.digest, decision: "approve" });
      break;
    }
    if (s.mission_state === "done" || s.mission_state === "error") break;
    await Bun.sleep(100);
  }
  for (let i = 0; i < 150; i++) {
    const s = await get("/status");
    if (s.mission_state === "done" || s.mission_state === "error") return s;
    await Bun.sleep(100);
  }
  throw new Error("timeout misiune: " + text);
}

// 1. Web search prin poartă, cu sursă citată
let s = await missionAndApprove("caută pe web: hades core runtime");
check("web_search executat după aprobare, sursă în răspuns",
  (s.last_result?.text ?? "").includes("example.com/hades"), s.last_result?.text);

// 2. Web fetch pagină publică
s = await missionAndApprove("deschide https://example.com/pagina");
check("web_fetch cu titlu + sursă", (s.last_result?.text ?? "").includes("Pagina Exemplu"));

// 3. SSRF: fetch spre tailnet respins, fără cerere
s = await missionAndApprove("deschide http://100.64.0.1:8890/status.json");
check("SSRF tailnet respins în rezultat", /respins|privat|SSRF|nepublic|blocat/i.test(s.last_result?.text ?? ""),
  s.last_result?.text);

// 4. GitHub search read-only
s = await missionAndApprove("caută pe github: MeoW");
check("github_search cu repo + URL", (s.last_result?.text ?? "").includes("github.com/danielsmk/MeoW"));

// 5. Artefact din misiune + listă + deschidere izolată
s = await missionAndApprove("fă un artefact: Raport test | # Salut\nConținut **aur** pe negru.");
const arts = await get("/artifacts");
check("artefact creat din misiune, listat", arts.artifacts?.length >= 1
  && arts.artifacts[0].title === "Raport test", JSON.stringify(arts));
const artHtml = await (await fetch(`${base}/artifacts/${arts.artifacts[0].id}`, { headers: auth })).text();
check("artefact HTML aur-pe-negru, fără script", artHtml.includes("Salut") && !artHtml.includes("<script"));
const noAuth = await fetch(`${base}/artifacts/${arts.artifacts[0].id}`);
check("artefact fără token = 401 (WebView nu primește token, app aduce HTML-ul)", noAuth.status === 401);

// 6. Identitate + setări prin poartă
const id0 = await get("/identity");
check("identitate: Hades 🔱 + model + buget", id0.name === "Hades" && id0.avatar === "🔱" && id0.budget_daily > 0);
const setProp = await post("/settings", { budget_daily: 123456, default_tier: "confidential" });
check("setări = aprobare pending, nu efect direct", setProp.http === 202 && setProp.body.pending_approval === true);
check("buget neschimbat înainte de aprobare", (await get("/identity")).budget_daily !== 123456);
const setDetail = await get(`/approvals/${setProp.body.approval.id}`);
await post(`/approvals/${setProp.body.approval.id}`, { digest: setDetail.digest, decision: "approve" });
const id1 = await get("/identity");
check("după aprobare: buget + tier aplicate", id1.budget_daily === 123456 && id1.default_tier === "confidential");

// 7. Status poartă artefacte + identitate
const st = await get("/status");
check("status: artifacts + identity", st.artifacts >= 1 && st.identity?.name === "Hades");

console.log(`\nlot-v08: ${passed}/${passed + failed}`);
server.stop(); core.close();
process.exit(failed ? 1 : 0);
