#!/usr/bin/env bun
/**
 * Felii Android v0.4: streaming SSE autentificat (răspuns progresiv),
 * ecran device citit cu parole mascate, acțiune device doar prin poarta
 * cu digest (propusă → aprobată → pending_device → ack), streaming real
 * de la un model SSE fals.
 */
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MeowCore, partialAnswer } from "../src/core.ts";
import { startServer } from "../src/server.ts";

let passed = 0, failed = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${detail}`); }
}

// partialAnswer: JSON incomplet → text parțial decodat
check("partialAnswer pe fragment", partialAnswer('{"answer": "Salut, Lo') === "Salut, Lo");
check("partialAnswer cu escape", partialAnswer('{"answer": "rând\\nunu') === "rând\nunu");
check("partialAnswer gol fără cheie", partialAnswer('{"alt": 1}') === "");

// ─── Model fals cu streaming SSE real ───
const fakeModel = Bun.serve({
  hostname: "127.0.0.1", port: 0,
  fetch(req) {
    const url = new URL(req.url);
    if (url.pathname.endsWith("/models")) return Response.json({ data: [{ id: "fake" }] });
    if (url.pathname.endsWith("/chat/completions")) {
      const chunks = [
        { choices: [{ delta: { tool_calls: [{ index: 0, id: "c1", function: { name: "final_answer", arguments: "" } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: '{"answer": "Răspuns ' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'curgând ' } }] } }] },
        { choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'progresiv, Lord."}' } }] }, finish_reason: "tool_calls" }] },
        { choices: [], usage: { prompt_tokens: 10, completion_tokens: 7, total_tokens: 17 } },
      ];
      const enc = new TextEncoder();
      const stream = new ReadableStream({
        async start(controller) {
          for (const c of chunks) {
            controller.enqueue(enc.encode(`data: ${JSON.stringify(c)}\n\n`));
            await Bun.sleep(30);
          }
          controller.enqueue(enc.encode("data: [DONE]\n\n"));
          controller.close();
        },
      });
      return new Response(stream, { headers: { "content-type": "text/event-stream" } });
    }
    return new Response("nf", { status: 404 });
  },
});

const dataDir = mkdtempSync(join(tmpdir(), "meow-android-test-"));
const sandboxDir = join(dataDir, "sandbox");
mkdirSync(sandboxDir, { recursive: true });
const core = new MeowCore({
  dataDir, sandboxDir,
  modelBaseUrl: `http://127.0.0.1:${fakeModel.port}/v1`, model: "fake",
  forceMock: false, approvalTimeoutMs: 5000,
});
await core.probeModel();
check("model fals detectat local", core.modelMode === "local", core.modelMode);
const server = startServer(core, "127.0.0.1", 0);
const base = `http://127.0.0.1:${server.port}`;
const pairCode = readFileSync(join(dataDir, "pairing-code.txt"), "utf8").trim();
const pairBody = (await (await fetch(`${base}/pair`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ code: pairCode, name: "android-test", scope: "local" }),
})).json()) as any;
const auth = { "x-hades-token": pairBody.token as string };
const post = async (path: string, body: unknown, headers: Record<string, string> = auth) => {
  const r = await fetch(base + path, {
    method: "POST", headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return { http: r.status, body: (await r.json().catch(() => ({}))) as any };
};
const get = async (path: string, headers: Record<string, string> = auth) => {
  const r = await fetch(base + path, { headers });
  return { http: r.status, body: (await r.json().catch(() => ({}))) as any };
};

// /stream fără token = 401
{
  const r = await fetch(`${base}/stream`);
  check("stream fără token refuzat", r.status === 401, String(r.status));
  await r.body?.cancel();
}

// ─── Streaming: evenimentele curg înainte de mission_end ───
const streamEvents: any[] = [];
const streamResp = await fetch(`${base}/stream`, { headers: auth });
check("stream autentificat pornește", streamResp.status === 200
  && (streamResp.headers.get("content-type") ?? "").includes("text/event-stream"));
const reader = streamResp.body!.getReader();
const decoder = new TextDecoder();
let sbuf = "";
const reading = (async () => {
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    sbuf += decoder.decode(value, { stream: true });
    let i: number;
    while ((i = sbuf.indexOf("\n\n")) >= 0) {
      const block = sbuf.slice(0, i); sbuf = sbuf.slice(i + 2);
      const data = block.split("\n").find((l) => l.startsWith("data: "))?.slice(6);
      if (data) { try { streamEvents.push(JSON.parse(data)); } catch { /* hello */ } }
    }
    if (streamEvents.some((e) => e.type === "mission_end")) break;
  }
})();
await post("/mission", { text: "spune ceva" });
await Promise.race([reading, Bun.sleep(10000)]);
await reader.cancel().catch(() => {});
const types = streamEvents.map((e) => e.type);
check("stream: mission_start + fsm prezente",
  types.includes("mission_start") && types.includes("fsm"), types.join(","));
const partials = streamEvents.filter((e) => e.type === "answer_partial")
  .map((e) => e.data.text as string);
check("stream: răspuns parțial progresiv (≥2 trepte crescătoare)",
  partials.length >= 2 && partials[0]!.length < partials.at(-1)!.length
  && partials.at(-1) === "Răspuns curgând progresiv, Lord.",
  JSON.stringify(partials));
check("stream: answer_final + mission_end la final",
  types.includes("answer_final") && types.at(-1) === "mission_end", types.join(","));

// ─── Ecran device: parola mascată în core chiar dacă clientul o trimite ───
{
  const r = await post("/device/screen", {
    package_name: "io.github.danielsmk.hades",
    elements: [
      { text: "Reîmprospătează", desc: "", class_name: "Button", clickable: true,
        password: false, bounds: [10, 20, 300, 90] },
      { text: "parola-mea-secreta", desc: "", class_name: "EditText", clickable: true,
        password: true, bounds: [10, 100, 300, 170] },
    ],
  });
  check("ecran device acceptat", r.http === 200 && r.body.elements === 2, JSON.stringify(r));
  const scr = await get("/device/screen");
  const texts = (scr.body.elements ?? []).map((e: any) => e.text);
  check("parola mascată în core", texts.includes("[parolă mascată]")
    && !JSON.stringify(scr.body).includes("parola-mea-secreta"), JSON.stringify(texts));
}

// ─── Acțiune device: doar prin poartă ───
{
  const prop = await post("/device/action",
    { action: "tap", x: 155, y: 55, label: "Reîmprospătează", package_name: "io.github.danielsmk.hades" });
  check("acțiune propusă (202, fără digest în răspuns)",
    prop.http === 202 && !!prop.body.approval?.id && !JSON.stringify(prop.body).includes("digest"),
    JSON.stringify(prop));
  const id = prop.body.approval.id as string;
  const before = await get("/device/actions/pending");
  check("înainte de aprobare: nimic de executat",
    (before.body.actions ?? []).length === 0, JSON.stringify(before.body));
  const detail = await get(`/approvals/${id}`);
  check("detaliul autentificat are text exact + digest",
    detail.http === 200 && String(detail.body.text).includes("tap (155,55)")
    && typeof detail.body.digest === "string" && detail.body.digest.length === 64,
    JSON.stringify(detail.body).slice(0, 200));
  const wrong = await post(`/approvals/${id}`,
    { digest: "0".repeat(64), decision: "approve" });
  check("digest greșit refuzat", wrong.http === 409, JSON.stringify(wrong));
  const ok = await post(`/approvals/${id}`,
    { digest: detail.body.digest, decision: "approve" });
  check("aprobare cu digest corect", ok.http === 200, JSON.stringify(ok));
  const pending = await get("/device/actions/pending");
  check("după aprobare: acțiunea așteaptă device-ul",
    (pending.body.actions ?? []).length === 1
    && pending.body.actions[0].args.action === "tap", JSON.stringify(pending.body));
  const ack = await post(`/device/actions/${id}/ack`, { ok: true, detail: "tap executat", gesture_completed: true, post_state_verified: true, post_package_name: "io.github.danielsmk.hades" });
  check("ack acceptat", ack.http === 200, JSON.stringify(ack));
  const ack2 = await post(`/device/actions/${id}/ack`, { ok: true, detail: "din nou", gesture_completed: true, post_state_verified: true, post_package_name: "io.github.danielsmk.hades" });
  check("ack dublu refuzat", ack2.http === 409, JSON.stringify(ack2));
  const after = await get("/device/actions/pending");
  check("după ack: coada goală", (after.body.actions ?? []).length === 0);
}

// Acțiune refuzată nu ajunge niciodată la device
{
  const prop = await post("/device/action", { action: "swipe", x: 100, y: 800, x2: 100, y2: 200, package_name: "io.github.danielsmk.hades" });
  const id = prop.body.approval.id as string;
  const detail = await get(`/approvals/${id}`);
  await post(`/approvals/${id}`, { digest: detail.body.digest, decision: "reject" });
  const pending = await get("/device/actions/pending");
  check("acțiune refuzată: nimic la device", (pending.body.actions ?? []).length === 0);
}

core.close();
server.stop(true);
fakeModel.stop(true);
console.log(failed === 0 ? `ANDROID PASS (${passed}/${passed})`
  : `ANDROID FAIL (${passed} ok, ${failed} căzute)`);
process.exit(failed === 0 ? 0 : 1);
