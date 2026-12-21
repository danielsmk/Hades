// Cablarea revizorului orb în gate: verdict atașat aprobării,
// consultativ (nu blochează decizia), absent fără revizor configurat.
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MeowCore } from "../src/core.ts";

let passed = 0, failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log("  ok", name); }
  else { failed++; console.log("  FAIL", name); }
}

async function scenario(
  reviewer: ((prompt: string) => Promise<string>) | undefined,
) {
  const dataDir = mkdtempSync(join(tmpdir(), "blind-gate-"));
  const sandboxDir = join(dataDir, "sandbox");
  mkdirSync(sandboxDir, { recursive: true });
  const prompts: string[] = [];
  const core = new MeowCore({
    dataDir, sandboxDir,
    modelBaseUrl: "http://127.0.0.1:9/v1", model: "heretic-9b",
    forceMock: true, approvalTimeoutMs: 10_000,
    blindReviewModel: "deepseek/deepseek-flash",
    ...(reviewer
      ? { blindReviewer: async (p: string) => { prompts.push(p); return reviewer(p); } }
      : {}),
  });
  const tc = { id: "t1", name: "write_file",
    arguments: { path: "nota.txt", content: "conținut de revizuit" } };
  const exec = (async () => {
    const perm = await (core as any).gate.check(tc, {});
    return perm.allowed ? (core as any).executeTool(tc) : perm;
  })() as Promise<any>;
  let approval: any = null;
  for (let i = 0; i < 100 && !approval; i++) {
    approval = core.pendingApprovals()[0] ?? null;
    if (!approval) await Bun.sleep(20);
  }
  return { core, exec, approval, prompts, sandboxDir };
}

// 1. AGREE atașat; revizorul a văzut conținutul, nu povestea
{
  const { core, exec, approval, prompts, sandboxDir } =
    await scenario(async () => '{"state":"AGREE","reasons":[]}');
  check("aprobare creată", !!approval);
  check("verdict AGREE atașat", approval?.blind_review?.state === "AGREE");
  check("revizorul a văzut diff/conținut",
    prompts.length === 1 && prompts[0]!.includes("conținut de revizuit"));
  check("summary poartă starea", core.approvalsSummary()[0]?.blind_review_state === "AGREE");
  const detail = core.approvalDetail(approval.id) as any;
  check("detaliul poartă verdictul", detail?.blind_review?.state === "AGREE");
  const decided = core.decideApproval(approval.id, approval.digest, "approve");
  check("gate decide normal (consultativ)", decided.ok === true);
  await exec;
  check("efectul s-a executat după aprobare",
    existsSync(join(sandboxDir, "nota.txt"))
    && readFileSync(join(sandboxDir, "nota.txt"), "utf8") === "conținut de revizuit");
}

// 2. OBJECTION nu e veto: Lord poate aproba oricum prin gate
{
  const { core, exec, approval } = await scenario(async () => JSON.stringify({
    state: "OBJECTION",
    reasons: [{ severity: "high", code: "risc", message: "pare riscant" }],
  }));
  check("verdict OBJECTION atașat", approval?.blind_review?.state === "OBJECTION");
  const decided = core.decideApproval(approval.id, approval.digest, "approve");
  check("OBJECTION nu blochează gate-ul", decided.ok === true);
  await exec;
}

// 3. Revizor căzut = UNAVAILABLE pe card, fluxul continuă
{
  const { core, exec, approval } =
    await scenario(async () => { throw new Error("model jos"); });
  check("eroare revizor = UNAVAILABLE",
    approval?.blind_review?.state === "UNAVAILABLE"
    && approval?.blind_review?.unavailable_cause === "error");
  core.decideApproval(approval.id, approval.digest, "reject");
  await exec;
}

// 4. Fără revizor configurat = câmp absent, cinstit
{
  const { core, exec, approval } = await scenario(undefined);
  check("fără revizor = fără câmp blind_review",
    !!approval && !("blind_review" in approval));
  check("summary null fără revizor",
    core.approvalsSummary()[0]?.blind_review_state === null);
  core.decideApproval(approval.id, approval.digest, "reject");
  await exec;
}

console.log(`blind-review-gate: ${passed}/${passed + failed}`);
if (failed) process.exit(1);
