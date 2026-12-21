#!/usr/bin/env bun
/**
 * Update din aplicație (felia A v0.9, partea CORE): manifest + APK
 * autentificate, publicare doar prin poarta cu digest, downgrade refuzat,
 * hash reverificat la servire (fișier corupt = refuz, zero octeți).
 */
import { existsSync, mkdtempSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MeowCore } from "../src/core.ts";
import { startServer } from "../src/server.ts";
import { UpdateStore, sha256Bytes } from "../src/update.ts";

const dataDir = mkdtempSync(join(tmpdir(), "meow-update-"));
const sandboxDir = join(dataDir, "sandbox");
mkdirSync(sandboxDir, { recursive: true });
const releasesDir = join(dataDir, "releases"); // implicitul core-ului

/** APK fals determinist, distinct per versiune (magic PK + umplutură). */
function fakeApk(seed: number, size = 8192): Uint8Array {
  const b = new Uint8Array(size);
  b.set([0x50, 0x4b, 0x03, 0x04]);
  for (let i = 4; i < size; i++) b[i] = (seed * 31 + i * 7) % 251;
  return b;
}
const sameBytes = (a: Uint8Array, b: Uint8Array) =>
  a.length === b.length && a.every((x, i) => x === b[i]);

const core = new MeowCore({
  dataDir, sandboxDir, modelBaseUrl: "http://127.0.0.1:9/v1",
  model: "heretic-9b", forceMock: true, approvalTimeoutMs: 60_000,
});
await core.probeModel();
const server = startServer(core, "127.0.0.1", 0);
const base = `http://127.0.0.1:${server.port}`;

let passed = 0, failed = 0;
const check = (name: string, cond: boolean, detail = "") => {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${detail}`); }
};

const pairCode = readFileSync(join(dataDir, "pairing-code.txt"), "utf8").trim();
const pairBody = await (await fetch(`${base}/pair`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ code: pairCode, name: "app", scope: "local" }),
})).json() as any;
const auth = { "x-hades-token": pairBody.token as string, "content-type": "application/json" };
// Device cloud read-only: poate citi manifestul, nu poate propune publicare.
const code2 = (await (await fetch(`${base}/pairing-code`,
  { method: "POST", headers: auth,
    body: JSON.stringify({ scope: "cloud", perms: ["read"] }) })).json() as any).code;
const cloudBody = await (await fetch(`${base}/pair`, {
  method: "POST", headers: { "content-type": "application/json" },
  body: JSON.stringify({ code: code2, name: "pi", scope: "cloud", perms: ["read"] }),
})).json() as any;
const cloudAuth = { "x-hades-token": cloudBody.token as string, "content-type": "application/json" };

const get = async (p: string, h: Record<string, string> = auth) => {
  const r = await fetch(base + p, { headers: h });
  return { http: r.status, body: await r.json().catch(() => null) as any, headers: r.headers };
};
const post = async (p: string, body: unknown, h: Record<string, string> = auth) => {
  const r = await fetch(base + p, { method: "POST", headers: h, body: JSON.stringify(body) });
  return { http: r.status, body: await r.json().catch(() => null) as any };
};
const decide = async (id: string, digest: string, decision: string) =>
  post(`/approvals/${id}`, { digest, decision });

// 1. Fără token: 401 pe toate cele trei rute
for (const [method, p] of [["GET", "/update/manifest"], ["GET", "/update/apk"],
                           ["POST", "/update/publish"]] as const) {
  const r = await fetch(base + p, { method });
  check(`${method} ${p} fără token = 401`, r.status === 401, String(r.status));
}
const badToken = await fetch(`${base}/update/manifest`,
  { headers: { "x-hades-token": "hades_gresit" } });
check("manifest cu token greșit = 401", badToken.status === 401);

// 2. Nimic publicat încă: 404 NO_UPDATE_PUBLISHED, directorul creat de core
check("directorul de release-uri creat la boot", existsSync(releasesDir));
let r: { http: number; body: any } = await get("/update/manifest");
check("manifest înainte de publicare = 404 NO_UPDATE_PUBLISHED",
  r.http === 404 && r.body?.error === "NO_UPDATE_PUBLISHED", JSON.stringify(r.body));
r = await get("/update/apk");
check("apk înainte de publicare = 404 NO_UPDATE_PUBLISHED",
  r.http === 404 && r.body?.error === "NO_UPDATE_PUBLISHED");

// 3. Validări la propunere
const apk8 = fakeApk(8);
writeFileSync(join(releasesDir, "hades-0.8.0.apk"), apk8);
r = await post("/update/publish", { version: "0.8.0", versionCode: 0 });
check("versionCode 0 = 400 VALIDATION", r.http === 400 && r.body?.error === "VALIDATION");
r = await post("/update/publish", { version: "../evil", versionCode: 8 });
check("version cu traversal = 400 VALIDATION", r.http === 400 && r.body?.error === "VALIDATION");
r = await post("/update/publish", { version: "0.8.0", versionCode: 8, file: "../evil.apk" });
check("file cu traversal = 400 VALIDATION", r.http === 400 && r.body?.error === "VALIDATION");
r = await post("/update/publish", { version: "9.9.9", versionCode: 99 });
check("fișier lipsă = 404 APK_NOT_FOUND", r.http === 404 && r.body?.error === "APK_NOT_FOUND");

// 4. Propunere fără aprobare = invizibil (manifest + apk + disc)
const sha8 = sha256Bytes(apk8);
const prop8 = await post("/update/publish",
  { version: "0.8.0", versionCode: 8, changelog: "Prima versiune cu update din app." });
check("publish = 202 pending_approval", prop8.http === 202 && prop8.body?.pending_approval === true,
  JSON.stringify(prop8.body));
check("candidatul poartă sha256 calculat din fișier + mărime",
  prop8.body?.candidate?.sha256 === sha8 && prop8.body?.candidate?.size === apk8.length
  && prop8.body?.candidate?.file === "hades-0.8.0.apk");
check("digestul pleacă spre device cu approve", typeof prop8.body?.approval?.digest === "string"
  && prop8.body.approval.digest.length === 64);
r = await get("/update/manifest");
check("manifest invizibil înainte de aprobare", r.http === 404);
r = await get("/update/apk");
check("apk invizibil înainte de aprobare", r.http === 404);
check("manifest.json nu există pe disc înainte de aprobare",
  !existsSync(join(releasesDir, "manifest.json")));
const detail8 = await get(`/approvals/${prop8.body.approval.id}`);
check("textul aprobat leagă versiune + versionCode + sha256 + changelog",
  detail8.body?.text?.includes("0.8.0") && detail8.body.text.includes("versionCode 8")
  && detail8.body.text.includes(sha8)
  && detail8.body.text.includes("Prima versiune cu update din app."));

// Digest greșit: poarta refuză, tot invizibil
const wrong = await decide(prop8.body.approval.id, "0".repeat(64), "approve");
check("digest greșit = 409 DIGEST_MISMATCH",
  wrong.http === 409 && wrong.body?.error === "DIGEST_MISMATCH", JSON.stringify(wrong.body));
r = await get("/update/manifest");
check("tot invizibil după digest greșit", r.http === 404);

// 5. După aprobare: vizibil, hash corect, APK byte-identic
const ok8 = await decide(prop8.body.approval.id, detail8.body.digest, "approve");
check("aprobare corectă = 200", ok8.http === 200 && ok8.body?.ok === true);
r = await get("/update/manifest");
check("manifest vizibil după aprobare, câmpuri exacte",
  r.http === 200 && r.body?.ok === true && r.body.version === "0.8.0"
  && r.body.versionCode === 8 && r.body.sha256 === sha8 && r.body.size === apk8.length
  && r.body.changelog === "Prima versiune cu update din app."
  && typeof r.body.published_at === "string" && !Number.isNaN(Date.parse(r.body.published_at))
  && r.body.url === "/update/apk", JSON.stringify(r.body));
check("manifest.json scris pe disc după aprobare",
  existsSync(join(releasesDir, "manifest.json")));
const apkResp = await fetch(`${base}/update/apk`, { headers: auth });
const apkBytes = new Uint8Array(await apkResp.arrayBuffer());
check("APK servit byte-identic cu fișierul publicat",
  apkResp.status === 200 && sameBytes(apkBytes, apk8));
check("hash-ul APK-ului descărcat = hash-ul din manifest",
  sha256Bytes(apkBytes) === r.body.sha256);
check("headere APK: content-type + length + disposition + sha256",
  apkResp.headers.get("content-type") === "application/vnd.android.package-archive"
  && apkResp.headers.get("content-length") === String(apk8.length)
  && (apkResp.headers.get("content-disposition") ?? "").includes("hades-0.8.0.apk")
  && apkResp.headers.get("x-hades-sha256") === sha8);

// 6. Downgrade refuzat la propunere (egal și mai mic)
r = await post("/update/publish", { version: "0.8.0", versionCode: 8, changelog: "din nou" });
check("versionCode egal cu publicat = 409 DOWNGRADE_REFUSED",
  r.http === 409 && r.body?.error === "DOWNGRADE_REFUSED", JSON.stringify(r.body));
const apk7 = fakeApk(7);
writeFileSync(join(releasesDir, "hades-0.7.0.apk"), apk7);
r = await post("/update/publish", { version: "0.7.0", versionCode: 7 });
check("versionCode mai mic = 409 DOWNGRADE_REFUSED",
  r.http === 409 && r.body?.error === "DOWNGRADE_REFUSED");

// 7. Device cloud read-only: citește manifestul, nu propune publicare
r = await get("/update/manifest", cloudAuth);
check("cloud read: manifest 200", r.http === 200 && r.body?.versionCode === 8);
const apk9 = fakeApk(9);
writeFileSync(join(releasesDir, "hades-0.9.0.apk"), apk9);
r = await post("/update/publish", { version: "0.9.0", versionCode: 9 }, cloudAuth);
check("cloud fără admin/local: publish = 403", r.http === 403, JSON.stringify(r.body));

// 8. Refuz la poartă: manifestul rămâne cel vechi; repropropunerea merge
const prop9a = await post("/update/publish", { version: "0.9.0", versionCode: 9, changelog: "v0.9" });
check("propunere 0.9.0 = 202, manifestul tot 0.8.0 înainte de aprobare",
  prop9a.http === 202 && (await get("/update/manifest")).body?.versionCode === 8);
const rej9 = await decide(prop9a.body.approval.id, prop9a.body.approval.digest, "reject");
check("refuz = 200, manifestul neschimbat",
  rej9.http === 200 && (await get("/update/manifest")).body?.versionCode === 8);
const prop9 = await post("/update/publish", { version: "0.9.0", versionCode: 9, changelog: "v0.9" });
await decide(prop9.body.approval.id, prop9.body.approval.digest, "approve");
r = await get("/update/manifest");
check("după aprobare manifestul e 0.9.0 cu hash-ul lui",
  r.body?.version === "0.9.0" && r.body.versionCode === 9
  && r.body.sha256 === sha256Bytes(apk9));

// 9. Ordine inversă de aprobare nu face downgrade (reverificare la execuție)
const apk10 = fakeApk(10); writeFileSync(join(releasesDir, "hades-0.10.0.apk"), apk10);
const apk11 = fakeApk(11); writeFileSync(join(releasesDir, "hades-0.11.0.apk"), apk11);
const prop10 = await post("/update/publish", { version: "0.10.0", versionCode: 10 });
const dup10 = await post("/update/publish", { version: "0.10.0", versionCode: 10 });
check("a doua propunere <= pending = 409 DOWNGRADE_REFUSED",
  dup10.http === 409 && dup10.body?.error === "DOWNGRADE_REFUSED");
const prop11 = await post("/update/publish", { version: "0.11.0", versionCode: 11 });
check("propunere mai mare peste pending = 202", prop10.http === 202 && prop11.http === 202);
await decide(prop11.body.approval.id, prop11.body.approval.digest, "approve");
check("aprobat 11 întâi: manifest 11",
  (await get("/update/manifest")).body?.versionCode === 11);
await decide(prop10.body.approval.id, prop10.body.approval.digest, "approve");
check("aprobat 10 după: manifestul rămâne 11 (fără downgrade prin ordine)",
  (await get("/update/manifest")).body?.versionCode === 11);

// 10. Fișier schimbat între propunere și aprobare: nimic publicat
const apk12a = fakeApk(12); writeFileSync(join(releasesDir, "hades-0.12.0.apk"), apk12a);
const prop12 = await post("/update/publish", { version: "0.12.0", versionCode: 12 });
writeFileSync(join(releasesDir, "hades-0.12.0.apk"), fakeApk(99)); // swap după propunere
await decide(prop12.body.approval.id, prop12.body.approval.digest, "approve");
check("swap de fișier după propunere: aprobare fără efect, manifest tot 11",
  (await get("/update/manifest")).body?.versionCode === 11);

// 11. Fișier publicat corupt: refuz la servire (manifest + apk), apoi revine
writeFileSync(join(releasesDir, "hades-0.11.0.apk"), fakeApk(55));
r = await get("/update/manifest");
check("fișier corupt: manifest = 500 APK_HASH_MISMATCH",
  r.http === 500 && r.body?.error === "APK_HASH_MISMATCH", JSON.stringify(r.body));
const corruptResp = await fetch(`${base}/update/apk`, { headers: auth });
const corruptBody = await corruptResp.text();
check("fișier corupt: apk = 500, zero octeți APK serviți",
  corruptResp.status === 500 && corruptBody.includes("APK_HASH_MISMATCH")
  && corruptBody.length < 500);
writeFileSync(join(releasesDir, "hades-0.11.0.apk"), apk11); // restaurat
r = await get("/update/manifest");
check("fișier restaurat: manifest din nou 200 / versionCode 11",
  r.http === 200 && r.body?.versionCode === 11
  && r.body.sha256 === sha256Bytes(apk11));

// 12. Persistență + manifest corupt fail-closed (store direct)
const reopened = new UpdateStore(releasesDir);
check("instanță nouă vede manifestul publicat de pe disc",
  reopened.published()?.versionCode === 11
  && reopened.published()?.sha256 === sha256Bytes(apk11));
const corruptDir = mkdtempSync(join(tmpdir(), "meow-update-corrupt-"));
writeFileSync(join(corruptDir, "manifest.json"), "{nu-i json");
let corruptCode = "";
try { new UpdateStore(corruptDir).published(); } catch (e: any) { corruptCode = e.code; }
check("manifest.json corupt = MANIFEST_CORRUPT (fail-closed)",
  corruptCode === "MANIFEST_CORRUPT");

// 13. Evenimente de audit prezente
const ev = await get("/events?n=100");
const types = (ev.body?.events ?? []).map((e: any) => e.type);
check("events: update:published + publish_refused în audit",
  types.includes("update:published") && types.includes("update:publish_refused"),
  types.filter((t: string) => t.startsWith("update:")).join(","));

console.log(`\nupdate: ${passed}/${passed + failed}`);
server.stop(); core.close();
process.exit(failed ? 1 : 0);
