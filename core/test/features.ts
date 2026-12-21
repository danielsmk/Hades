#!/usr/bin/env bun
/** Felii Muse-like: conversații separate, goals, joburi prin poartă, feed. */
import { mkdtempSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MeowCore } from "../src/core.ts";
import { startServer } from "../src/server.ts";

const dataDir = mkdtempSync(join(tmpdir(), "meow-features-"));
const sandboxDir = join(dataDir, "sandbox");
mkdirSync(sandboxDir, { recursive: true });
writeFileSync(join(sandboxDir, "a.txt"), "alfa");
const core = new MeowCore({
  dataDir, sandboxDir, modelBaseUrl: "http://127.0.0.1:9/v1",
  model: "heretic-9b", forceMock: true, approvalTimeoutMs: 5000,
});
await core.probeModel();
const server = startServer(core, "127.0.0.1", 0);
const base = `http://127.0.0.1:${server.port}`;
const pairCode = readFileSync(join(dataDir, "pairing-code.txt"), "utf8").trim();
const pairBody = await (await fetch(`${base}/pair`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ code: pairCode, name: "features", scope: "local" }),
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
async function waitDone() {
  for (let i = 0; i < 150; i++) {
    const s = await get("/status");
    if (s.mission_state === "done" || s.mission_state === "error") return s;
    await Bun.sleep(100);
  }
  throw new Error("timeout misiune");
}

// 1. Conversații separate
const c1 = (await get("/conversations")).conversations[0];
const c2 = (await post("/conversations", { title: "Side chat test" })).body.conversation;
check("conversație nouă creată + activă", !!c2?.id);
await post("/mission", { text: "listează fișierele acum te rog", conversation_id: c2.id });
await waitDone();
await post("/conversations/active", { id: c1.id });
await post("/mission", { text: "ce ai făcut?", conversation_id: c1.id });
await waitDone();
const convs = (await get("/conversations")).conversations;
const convA = convs.find((c: any) => c.id === c1.id);
const convB = convs.find((c: any) => c.id === c2.id);
check("istoric separat: B are misiunea lui", convB.messages.some((m: any) => m.text.includes("acum te rog")));
check("istoric separat: A nu are misiunea lui B", !convA.messages.some((m: any) => m.text.includes("acum te rog")));
check("răspuns hades în conversația corectă", convB.messages.some((m: any) => m.role === "hades"));

// 2. Goals + misiune legată
const goal = (await post("/goals", { title: "Hades similar cu Muse" })).body.goal;
check("goal creat activ", goal?.state === "active");
await post("/mission", { text: "listează fișierele", conversation_id: c1.id, goal_id: goal.id });
await waitDone();
check("goal vizibil în listă", (await get("/goals")).goals.some((g: any) => g.id === goal.id));
check("goal închis", (await post("/goals/close", { id: goal.id })).http === 200
  && (await get("/goals")).goals.find((g: any) => g.id === goal.id).state === "done");

// 3. Job prin poartă: creare = aprobare, nu efect direct
const jobReq = await post("/jobs", { title: "Verificare test", mission_text: "listează fișierele", interval_minutes: 1 });
check("job cerut = aprobare pending, nu creat", jobReq.http === 202
  && (await get("/jobs")).jobs.length === 0);
const approval = jobReq.body.approval;
const decide = await post(`/approvals/${approval.id}`, { digest: approval.digest, decision: "approve" });
check("job aprobat cu digest", decide.http === 200);
await Bun.sleep(300);
const jobs = (await get("/jobs")).jobs;
check("job creat după aprobare", jobs.length === 1 && jobs[0].enabled === true);
// Forțează scadența și rulează schedulerul: misiunea jobului chiar pornește.
(core.features as any).data.jobs[0].next_run_at = new Date(Date.now() - 1000).toISOString();
core.runDueJobs();
await waitDone();
const afterRun = (await get("/jobs")).jobs[0];
check("job rulat la scadență (runs=1, next în viitor)", afterRun.runs === 1
  && Date.parse(afterRun.next_run_at) > Date.now());
const ev = await get("/events?n=50");
check("rularea jobului vizibilă în events", JSON.stringify(ev).includes("job:run"));
core.features.toggleJob(jobs[0].id, false);
check("job dezactivat", (await get("/jobs")).jobs[0].enabled === false);
check("job dezactivat nu e due", core.features.dueJobs(Date.now() + 10 * 60_000).length === 0);

// 4. Feed din stare reală
const feed = (await get("/feed")).cards;
check("feed are carduri cu sursă", feed.length > 0 && feed.every((c: any) => c.source && c.title));
check("feed include starea memoriei", feed.some((c: any) => c.title.includes("memoriei")));

console.log(`\nfeatures: ${passed}/${passed + failed}`);
server.stop(true);
core.close();
process.exit(failed ? 1 : 0);
