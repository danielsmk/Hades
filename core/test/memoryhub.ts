#!/usr/bin/env bun
/**
 * MemoryHub: clienți multipli peste aceeași memorie, cu token per device
 * (scope local|cloud, perms read/propose/approve/mission/admin).
 * Proposal-first: clientul propune, doar Lord (approve + digest) aplică;
 * confidential e withheld spre cloud, conflictul nu suprascrie tăcut.
 */
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MeowCore } from "../src/core.ts";
import { startServer } from "../src/server.ts";

let passed = 0, failed = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${detail}`); }
}
const short = (v: unknown) => JSON.stringify(v).slice(0, 300);

const dataDir = mkdtempSync(join(tmpdir(), "meow-memoryhub-test-"));
const sandboxDir = join(dataDir, "sandbox");
mkdirSync(sandboxDir, { recursive: true });
const core = new MeowCore({
  dataDir, sandboxDir,
  modelBaseUrl: "http://127.0.0.1:9/v1", model: "mock",
  forceMock: true, approvalTimeoutMs: 5000,
});
const server = startServer(core, "127.0.0.1", 0);
const base = `http://127.0.0.1:${server.port}`;

const req = async (method: string, path: string, token?: string, body?: unknown) => {
  const r = await fetch(base + path, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(token ? { "x-hades-token": token } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  return { http: r.status, body: (await r.json().catch(() => ({}))) as any };
};
const get = (path: string, token: string) => req("GET", path, token);
const post = (path: string, token: string, body: unknown) => req("POST", path, token, body);
const recall = (token: string, q: string, extra = "") =>
  get(`/memory/recall?q=${encodeURIComponent(q)}${extra}`, token);
const hitsWith = (r: any, frag: string) =>
  ((r.body.hits ?? []) as any[]).filter((h) => String(h.text).includes(frag));

try {
  // ─── Device-uri: Lord prin pairing (local, toate permisiunile),
  //     restul create direct prin core.devices (calea CLI admin local) ───
  const pairCode = readFileSync(join(dataDir, "pairing-code.txt"), "utf8").trim();
  const paired = await req("POST", "/pair", undefined, {
    code: pairCode, name: "lord-local", scope: "local",
    perms: ["read", "propose", "approve", "mission", "admin"],
  });
  check("pairing Lord local emite token", paired.http === 200 && !!paired.body.token, short(paired));
  const lord = paired.body.token as string;
  const cloud = core.devices.createDevice("cloud-pi", "cloud", ["read", "propose"]).token;
  const cloud2 = core.devices.createDevice("cloud-al-doilea", "cloud", ["read", "propose"]).token;
  const readonly = core.devices.createDevice("cloud-readonly", "cloud", ["read"]).token;

  /** Lord aprobă prin digest: îl ia din detaliul autentificat dacă nu-l are. */
  const approveAsLord = async (approvalId: string, digest?: string) => {
    let d = digest;
    if (!d) {
      const detail = await get(`/approvals/${approvalId}`, lord);
      d = detail.body.digest as string;
    }
    return post(`/approvals/${approvalId}`, lord, { digest: d, decision: "approve" });
  };
  /** Propune ca Lord și aprobă imediat (digestul vine în răspuns, are approve). */
  const seedApproved = async (body: Record<string, unknown>) => {
    const prop = await post("/memory/propose", lord, body);
    const ok = await approveAsLord(prop.body.approval?.id, prop.body.approval?.digest);
    return { prop, ok };
  };

  // Sămânță aprobată, ca manifestul să aibă un namespace real de raportat.
  const seedText = "Lord preferă ceaiul de mentă dimineața în bucătărie";
  const seed = await seedApproved({ text: seedText, type: "preference", tier: "internal" });
  check("setup: fapt semănat aprobat de Lord",
    seed.prop.http === 202 && seed.ok.http === 200, short(seed));

  // ─── 1. Manifest handshake ───
  {
    const m = await get("/memory/manifest", cloud);
    check("manifest: 200 + service hades-memoryhub",
      m.http === 200 && m.body.service === "hades-memoryhub", short(m));
    check("manifest: contract_version 1.0", m.body.contract_version === "1.0", short(m.body));
    check("manifest: namespaces include tipul existent (preference)",
      Array.isArray(m.body.namespaces) && m.body.namespaces.includes("preference"),
      short(m.body.namespaces));
    check("manifest: capabilities recall/propose/proposals",
      ["recall", "propose", "proposals"].every((c) => (m.body.capabilities ?? []).includes(c)),
      short(m.body.capabilities));
    check("manifest: caller cloud + perms clientului [read, propose]",
      m.body.caller === "cloud"
      && JSON.stringify(m.body.device?.perms) === JSON.stringify(["read", "propose"]),
      short(m.body.device));
    const mr = await get("/memory/manifest", readonly);
    check("manifest: perms read-only raportate [read]",
      JSON.stringify(mr.body.device?.perms) === JSON.stringify(["read"]), short(mr.body.device));
  }

  // ─── 2. Token read-only: citește, nu scrie, nu comandă, nu aprobă ───
  {
    const r = await recall(readonly, "mentă");
    check("read-only: recall ok, găsește faptul aprobat",
      r.http === 200 && hitsWith(r, "mentă").length >= 1, short(r.body));
    const rn = await recall(readonly, "mentă", "&namespace=preference");
    check("read-only: recall filtrat pe namespace=preference",
      rn.http === 200 && (rn.body.hits ?? []).length >= 1
      && rn.body.hits.every((h: any) => h.type === "preference"), short(rn.body));
    const prop = await post("/memory/propose", readonly,
      { text: "Fapt interzis de la read-only despre cometa violetă", type: "fact" });
    check("read-only: propose 403", prop.http === 403, short(prop));
    const mission = await post("/mission", readonly, { text: "listează fișierele" });
    check("read-only: mission 403", mission.http === 403, short(mission));
    const approve = await post("/approvals/orice-id", readonly,
      { digest: "0".repeat(64), decision: "approve" });
    check("read-only: approve 403", approve.http === 403, short(approve));
  }

  // ─── 3. Client cloud propune: pending, nu amintire, fără digest ───
  const cloudText = "Proiectul zebră-quasar folosește coada vulcanică pentru sincronizare nocturnă";
  const cloudProp = await post("/memory/propose", cloud, {
    text: cloudText, type: "fact", tier: "internal",
    source: "spus explicit de Lord", // tentativă de falsificare a provenienței
  });
  const cloudApprovalId = cloudProp.body.approval?.id as string;
  {
    check("cloud propose: 202 + proposal pending",
      cloudProp.http === 202 && cloudProp.body.proposal?.status === "pending"
      && !!cloudApprovalId, short(cloudProp));
    check("cloud propose: source forțat client:<nume>, nu cel declarat",
      String(cloudProp.body.proposal?.source ?? "").startsWith("client:cloud-pi"),
      short(cloudProp.body.proposal?.source));
    check("cloud propose: digest absent din răspuns (fără approve)",
      !("digest" in (cloudProp.body.approval ?? {}))
      && !JSON.stringify(cloudProp.body).includes('"digest"'), short(cloudProp.body));
    const props = await get("/memory/proposals", cloud);
    const mine = (props.body.proposals ?? []).find((p: any) => p.id === cloudProp.body.proposal?.id);
    check("cloud propose: apare pending în /memory/proposals",
      !!mine && mine.status === "pending" && String(mine.text).includes("vulcanică"),
      short(props.body));
    const rCloud = await recall(cloud, "vulcanică");
    const rLord = await recall(lord, "vulcanică");
    check("cloud propose: NU e în recall ca amintire (nici cloud, nici local)",
      hitsWith(rCloud, "vulcanică").length === 0 && hitsWith(rLord, "vulcanică").length === 0,
      short({ cloud: rCloud.body.hits, lord: rLord.body.hits }));
    const selfApprove = await post(`/approvals/${cloudApprovalId}`, cloud,
      { digest: "0".repeat(64), decision: "approve" });
    check("cloud propose: nu-și poate aproba singur propunerea (403)",
      selfApprove.http === 403, short(selfApprove));
    const detail = await get(`/approvals/${cloudApprovalId}`, cloud);
    check("cloud propose: nu poate citi detaliul cu digest (403)",
      detail.http === 403, short(detail));
  }

  // ─── 4. Confidential: withheld spre cloud, vizibil local ───
  {
    const confText = "Codul seifului albastru-zmeură este păstrat în sertarul biroului";
    const prop = await post("/memory/propose", lord,
      { text: confText, type: "fact", tier: "confidential" });
    check("confidential: propus de Lord, digest prezent (are approve)",
      prop.http === 202 && typeof prop.body.approval?.digest === "string", short(prop.body));
    const propsCloud = await get("/memory/proposals", cloud);
    const seen = (propsCloud.body.proposals ?? [])
      .find((p: any) => p.id === prop.body.proposal?.id);
    check("confidential: propunerea e sanitizată spre cloud (fără text)",
      !!seen && !JSON.stringify(seen).includes("zmeură")
      && !JSON.stringify(seen).includes("sertarul"), short(seen));
    const ok = await approveAsLord(prop.body.approval.id, prop.body.approval.digest);
    check("confidential: aprobat de Lord", ok.http === 200, short(ok));

    const rCloud = await recall(cloud, "seifului");
    const withheldHit = (rCloud.body.hits ?? [])
      .find((h: any) => h.tier === "confidential");
    check("confidential: recall cloud = withheld, fără textul faptului",
      !!withheldHit && withheldHit.withheld === true
      && !JSON.stringify(rCloud.body.hits).includes("zmeură")
      && !JSON.stringify(rCloud.body.hits).includes("sertarul"),
      short(rCloud.body.hits));
    const rLord = await recall(lord, "seifului");
    const localHit = hitsWith(rLord, "zmeură")[0];
    check("confidential: recall local = text vizibil, withheld false",
      !!localHit && localHit.withheld === false, short(rLord.body.hits));
  }

  // ─── 5. Conflict între doi clienți: propunere conflict, nu suprascriere ───
  {
    const existingText = "Lord preferă cafeaua tare fără zahăr la birou";
    const seedFact = await seedApproved({ text: existingText, type: "preference", tier: "internal" });
    check("conflict setup: faptul existent aprobat",
      seedFact.prop.body.proposal?.kind === "new" && seedFact.ok.http === 200,
      short(seedFact.prop.body.proposal));

    const contraText = "Lord nu preferă cafeaua tare fără zahăr la birou";
    const contra = await post("/memory/propose", cloud2,
      { text: contraText, type: "preference", tier: "internal" });
    const p = contra.body.proposal ?? {};
    check("conflict: al doilea client → proposal kind conflict",
      contra.http === 202 && p.kind === "conflict" && p.status === "pending", short(p));
    check("conflict: proposed_winner + reason + conflict_reason în ledger",
      (p.proposed_winner === "candidate" || p.proposed_winner === "existing")
      && typeof p.reason === "string" && p.reason.length > 0
      && typeof p.conflict_reason === "string" && p.conflict_reason.length > 0
      && !!p.target_id, short(p));
    const props = await get("/memory/proposals", lord);
    const inLedger = (props.body.proposals ?? []).find((x: any) => x.id === p.id);
    check("conflict: vizibil pending în /memory/proposals cu winner+reason",
      !!inLedger && inLedger.kind === "conflict"
      && inLedger.proposed_winner === p.proposed_winner && !!inLedger.reason,
      short(inLedger));

    const r = await recall(cloud, "cafeaua");
    check("conflict: existentul rămâne în recall, negația nu l-a suprascris",
      hitsWith(r, existingText).length >= 1 && hitsWith(r, contraText).length === 0,
      short(r.body.hits));
  }

  // ─── 6. Aprobarea lui Lord (digest) promovează propunerea cloud ───
  {
    const detail = await get(`/approvals/${cloudApprovalId}`, lord);
    check("aprobare Lord: detaliul autentificat dă digestul (64 hex)",
      detail.http === 200 && typeof detail.body.digest === "string"
      && detail.body.digest.length === 64, short(detail.body).slice(0, 200));
    const ok = await post(`/approvals/${cloudApprovalId}`, lord,
      { digest: detail.body.digest, decision: "approve" });
    check("aprobare Lord: POST /approvals/:id cu digest corect = 200",
      ok.http === 200 && ok.body.ok === true, short(ok));

    // Aplicarea e sincronă în core, dar așteptăm scurt dacă devine async.
    let rCloud = await recall(cloud, "vulcanică");
    for (let i = 0; i < 20 && hitsWith(rCloud, "vulcanică").length === 0; i++) {
      await Bun.sleep(100);
      rCloud = await recall(cloud, "vulcanică");
    }
    const rLord = await recall(lord, "vulcanică");
    check("aprobare Lord: amintirea e regăsibilă de clientul cloud",
      hitsWith(rCloud, cloudText).length >= 1, short(rCloud.body.hits));
    check("aprobare Lord: amintirea e regăsibilă și local",
      hitsWith(rLord, cloudText).length >= 1, short(rLord.body.hits));
    const props = await get("/memory/proposals", cloud);
    check("aprobare Lord: propunerea nu mai e pending",
      !(props.body.proposals ?? []).some((p: any) => p.id === cloudProp.body.proposal?.id),
      short(props.body));
  }

  // ─── 7. Anchored cerut de cloud fără approve → 403 explicit (patch pi10 #8;
  // contract vechi: tăiat tacit la false — clientul credea că a ancorat) ───
  {
    const prop = await post("/memory/propose", cloud, {
      text: "Farul portocaliu de pe dealul nordic luminează portul pescăresc",
      type: "fact", tier: "internal", anchored: true,
    });
    check("anchored: cerut de cloud fără approve → 403 explicit",
      prop.http === 403, short(prop.body));
    const props = await get("/memory/proposals", lord);
    check("anchored: nicio propunere creată la refuz",
      !(props.body.proposals ?? []).some((p: any) =>
        String(p.text ?? "").includes("Farul portocaliu")), short(props.body));
  }
} catch (err) {
  failed++;
  console.log(`  ✗ excepție neașteptată: ${err instanceof Error ? err.stack : String(err)}`);
} finally {
  core.close();
  server.stop(true);
}
console.log(failed === 0 ? `MEMORYHUB PASS (${passed}/${passed})`
  : `MEMORYHUB FAIL (${passed} ok, ${failed} căzute)`);
process.exit(failed === 0 ? 0 : 1);
