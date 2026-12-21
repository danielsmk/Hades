#!/usr/bin/env bun
/**
 * pi25-b: 5 fix-uri de securitate (delegate config RO symlink, artifacts
 * writeAtomic tmp unic, web DNS in bugetul de timeout, providers decontare
 * partiala la stream rupt, update APK symlink refuzat).
 */
import {
  closeSync, constants as fsConstants, lstatSync, mkdirSync, mkdtempSync,
  openSync, readFileSync, readdirSync, statSync, symlinkSync, unlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildBwrapArgv, DelegateSandboxError, PI_CONFIG_FILES_RO,
} from "../src/delegate-sandbox.ts";
import { ArtifactsStore } from "../src/artifacts.ts";
import { webFetch } from "../src/web.ts";
import { makeCallModel, ProviderBudgetTracker } from "../src/providers.ts";
import { UpdateStore, sha256Bytes } from "../src/update.ts";

let passed = 0, failed = 0;
const check = (name: string, cond: boolean, detail = "") => {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${detail}`); }
};
const throwsError = (fn: () => unknown): unknown => {
  try { fn(); return null; } catch (e) { return e; }
};

// 1. delegate-sandbox: fisier config RO symlink refuzat inainte de --ro-bind
{
  const base = mkdtempSync(join(tmpdir(), "pi25-delegate-"));
  const work = join(base, "work");
  mkdirSync(work);
  const piDir = join(base, "bin");
  mkdirSync(piDir);
  const piBin = join(piDir, "pi");
  writeFileSync(piBin, "#!/bin/sh\n", { mode: 0o755 });
  const cfgDir = join(base, "cfg");
  mkdirSync(cfgDir);
  writeFileSync(join(cfgDir, "auth.json"), '{"fake":"auth"}');
  writeFileSync(join(cfgDir, "models.json"), '{"fake":"models"}');
  writeFileSync(join(cfgDir, "settings.json"), '{"fake":"settings"}');
  const fd = openSync(work, fsConstants.O_RDONLY | (fsConstants.O_DIRECTORY ?? 0));
  try {
    const regular = buildBwrapArgv("bwrap", {
      piBin, piArgs: [], sandboxDirFd: fd, timeoutMs: 1000, authDirRo: cfgDir,
    });
    check("1 delegate: fisierele config regulate se monteaza ca inainte",
      regular.configFilesRo.join(",") === PI_CONFIG_FILES_RO.join(","),
      regular.configFilesRo.join(","));

    const canary = join(base, "canary-host.txt");
    writeFileSync(canary, "CANAR-HOST-ARBITRAR");
    unlinkSync(join(cfgDir, "models.json"));
    symlinkSync(canary, join(cfgDir, "models.json"));
    const err = throwsError(() => buildBwrapArgv("bwrap", {
      piBin, piArgs: [], sandboxDirFd: fd, timeoutMs: 1000, authDirRo: cfgDir,
    }));
    check("1 delegate: symlink in config RO refuzat cu DelegateSandboxError",
      err instanceof DelegateSandboxError, String(err));
    check("1 delegate: refuzul numeste symlink-ul",
      err instanceof Error && /symlink/i.test(err.message), String(err));
  } finally {
    closeSync(fd);
  }
}

// 2. artifacts writeAtomic: tmp unic + wx + 0600, symlink plantat nu e urmat
{
  const dataDir = mkdtempSync(join(tmpdir(), "pi25-artifacts-"));
  const store = new ArtifactsStore(dataDir);
  const id = "aaaaaaaaaaaa";
  const canary = join(dataDir, "canary.txt");
  writeFileSync(canary, "CANAR-INTACT");
  const artDir = join(dataDir, "artifacts");
  symlinkSync(canary, join(artDir, `${id}.html.tmp`));
  const meta = store.create({ id, title: "Test", text: "continut artefact sigur" });
  check("2 artifacts: symlink-ul plantat pe .tmp nu e urmat",
    readFileSync(canary, "utf8") === "CANAR-INTACT",
    readFileSync(canary, "utf8").slice(0, 80));
  const htmlPath = join(artDir, `${id}.html`);
  const metaPath = join(artDir, `${id}.json`);
  check("2 artifacts: html e fisier regulat cu continutul corect",
    lstatSync(htmlPath).isFile() && Boolean(store.get(meta.id)?.html.includes("continut artefact sigur")));
  check("2 artifacts: mode 0600 pe html si json",
    (statSync(htmlPath).mode & 0o777) === 0o600
      && (statSync(metaPath).mode & 0o777) === 0o600,
    `${(statSync(htmlPath).mode & 0o777).toString(8)},${(statSync(metaPath).mode & 0o777).toString(8)}`);
  const leftovers = readdirSync(artDir).filter((f) => f.includes(".tmp") && f !== `${id}.html.tmp`);
  check("2 artifacts: niciun tmp unic ramas pe disc", leftovers.length === 0, leftovers.join(","));

  // Al doilea store in acelasi dir: scrierile concurente nu se calca pe tmp fix
  const store2 = new ArtifactsStore(dataDir);
  const id2 = "bbbbbbbbbbbb";
  const meta2 = store2.create({ id: id2, title: "Concomitent", text: "al doilea" });
  check("2 artifacts: a doua scriere in acelasi director reuseste",
    meta2.id === id2 && Boolean(store.get(id2)?.html.includes("al doilea")));
}

// 3. web guardedGet: DNS-ul intra in bugetul de timeout
{
  let transportCalls = 0;
  const started = Date.now();
  let err: unknown = null;
  try {
    await webFetch("https://slow-dns.example.com/", {
      timeoutMs: 100,
      resolveDns: async () => {
        await new Promise((r) => setTimeout(r, 400));
        return ["93.184.216.34"];
      },
      transportFn: async () => {
        transportCalls++;
        return {
          status: 200,
          headers: { get: (n: string) => n.toLowerCase() === "content-type" ? "text/html" : null },
          body: new Response("<html><head><title>ok</title></head><body>ok</body></html>").body,
          text: async () => "ok",
        };
      },
    });
  } catch (e) { err = e; }
  const elapsed = Date.now() - started;
  check("3 web: DNS peste deadline respinge cu eroare de timeout",
    err instanceof Error && /Timeout/.test(err.message), String(err));
  check("3 web: respingerea sta in bugetul de timp (~100ms)", elapsed < 300, `${elapsed}ms`);
  check("3 web: transportul nu e apelat daca DNS depaseste deadline", transportCalls === 0,
    String(transportCalls));

  const ok = await webFetch("https://fast-dns.example.com/", {
    timeoutMs: 1000,
    resolveDns: async () => ["93.184.216.34"],
    transportFn: async (req) => ({
      status: 200,
      headers: { get: (n: string) => n.toLowerCase() === "content-type" ? "text/html" : null },
      body: new Response(`<html><head><title>${req.ip}</title></head><body><p>ok</p></body></html>`).body,
      text: async () => "",
    }),
  });
  check("3 web: pinning-ul si calea normala raman neschimbate",
    ok.title === "93.184.216.34", ok.title);
}

// 4. providers streaming: stream rupt la mijloc deconteaza textul partial
{
  const day = new Date("2026-12-21T10:00:00Z");
  const provider: any = {
    id: "p", kind: "cloud", baseUrl: "https://api.example/v1", model: "m",
    apiKeyEnv: "K", contextTokens: 1000, budgetDailyTokens: 1000, enabled: true,
  };
  const msgs: any = [{ role: "user", content: "salut" }];
  const callOpts: any = {
    tools: [], signal: new AbortController().signal, maxTokens: 64,
    callbacks: {
      onToken: () => {}, onReasoning: () => {},
      onToolCallBegin: () => {}, onToolCallDelta: () => {},
    },
  };
  const partialText = "abcdefghij".repeat(5); // 50 caractere -> 13 tokeni estimati
  const chunk = `data: ${JSON.stringify({
    choices: [{ delta: { content: partialText }, finish_reason: null }],
  })}\n\n`;
  const encoder = new TextEncoder();
  let reads = 0;
  const brokenBody: any = {
    getReader() {
      return {
        async read() {
          if (reads++ === 0) return { done: false, value: encoder.encode(chunk) };
          throw new Error("stream rupt la mijloc");
        },
        async cancel() {},
      };
    },
  };
  const budgets = new ProviderBudgetTracker(() => day);
  const fetchBroken: any = async () => ({
    ok: true, status: 200,
    headers: { get: () => "text/event-stream" },
    text: async () => "", json: async () => ({}), body: brokenBody,
  });
  let err: unknown = null;
  try {
    await makeCallModel(provider, fetchBroken, { env: { K: "x" }, budgets, now: day, stream: true })(
      msgs, callOpts);
  } catch (e) { err = e; }
  check("4 providers: eroarea stream-ului rupt se propaga",
    err instanceof Error && /stream rupt la mijloc/.test(err.message), String(err));
  check("4 providers: estimarea textului partial e decontata in buget",
    budgets.usedToday("p", day) === Math.ceil(partialText.length / 4),
    String(budgets.usedToday("p", day)));

  const fullText = "raspuns complet de test";
  const sse = [
    `data: ${JSON.stringify({ choices: [{ delta: { content: fullText }, finish_reason: null }] })}`,
    `data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 } })}`,
    "data: [DONE]", "",
  ].join("\n");
  const budgetsOk = new ProviderBudgetTracker(() => day);
  const fetchOk: any = async () => ({
    ok: true, status: 200,
    headers: { get: () => "text/event-stream" },
    text: async () => sse, json: async () => ({}), body: new Response(sse).body,
  });
  await makeCallModel(provider, fetchOk, { env: { K: "x" }, budgets: budgetsOk, now: day, stream: true })(
    msgs, callOpts);
  check("4 providers: calea de succes deconteaza o singura data (fara dublare)",
    budgetsOk.usedToday("p", day) === 7, String(budgetsOk.usedToday("p", day)));
}

// 5. update readCandidate + verified: APK symlink refuzat, regulat neschimbat
{
  const base = mkdtempSync(join(tmpdir(), "pi25-update-"));
  const releases = join(base, "releases");
  const store = new UpdateStore(releases);
  const apkBytes = new TextEncoder().encode("continut apk regulat de test");
  const hostBytes = new TextEncoder().encode("CANAR-APK-HOST-ARBITRAR");
  const hostPath = join(base, "host-secret.apk");
  writeFileSync(hostPath, hostBytes);
  symlinkSync(hostPath, join(releases, "hades-0.1.0.apk"));

  const errCandidate = throwsError(() => store.readCandidate("hades-0.1.0.apk"));
  check("5 update: readCandidate refuza APK symlink",
    errCandidate instanceof Error && /symlink|regulat/i.test(errCandidate.message),
    String(errCandidate));

  writeFileSync(join(releases, "hades-0.2.0.apk"), apkBytes);
  const cand = store.readCandidate("hades-0.2.0.apk");
  check("5 update: APK regulat citit ca inainte",
    cand.sha256 === sha256Bytes(apkBytes) && cand.bytes.length === apkBytes.length);

  store.writeManifest({
    version: "0.1.0", versionCode: 1, file: "hades-0.1.0.apk",
    sha256: sha256Bytes(hostBytes), size: hostBytes.length,
    changelog: "symlink", published_at: "2026-12-21T00:00:00Z",
  });
  const errVerified = throwsError(() => store.verified());
  check("5 update: verified refuza APK symlink",
    errVerified instanceof Error && /symlink|regulat/i.test(errVerified.message),
    String(errVerified));

  store.writeManifest({
    version: "0.2.0", versionCode: 2, file: "hades-0.2.0.apk",
    sha256: sha256Bytes(apkBytes), size: apkBytes.length,
    changelog: "regulat", published_at: "2026-12-21T00:00:01Z",
  });
  const verified = store.verified();
  check("5 update: APK regulat servit ca inainte",
    verified.manifest.versionCode === 2
      && verified.bytes.length === apkBytes.length
      && sha256Bytes(verified.bytes) === sha256Bytes(apkBytes));
}

console.log(`pi25-b: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
