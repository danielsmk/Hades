// Bug S20 21:04: summary-ul aprobării afișa text tehnic brut în chat.
import { approvalHumanSummary, containsRawTech } from "../src/approval-summary.ts";

let passed = 0, failed = 0;
function check(name: string, cond: boolean) {
  if (cond) { passed++; console.log("  ok", name); }
  else { failed++; console.log("  FAIL", name); }
}

const rawDelegate =
  "delegate_to_pi (sandbox bwrap read-only /work, mediu minim, output ≤64KiB, " +
  "--no-mcp/--no-extensions, provider deepseek/deepseek-flash, config pi RO doar " +
  "auth.json+models.json+settings.json, raport în buclă)\n---\nanalizează memoria";

const human = approvalHumanSummary("delegate_to_pi", rawDelegate);
check("card uman delegate", human === "Delegare la pi pentru analiză — aprobă o dată");
for (const banned of ["bwrap", "--no-mcp", "≤64KiB", "auth.json", "delegate_to_pi", "sandbox", "/work"]) {
  check(`0 termen brut: ${banned}`, !human.includes(banned));
}
check("write_file uman", !containsRawTech(approvalHumanSummary("write_file", "write_file nota.txt\n---\nx")));
check("web_search uman", approvalHumanSummary("web_search", "web_search (interogarea pleacă extern)\n---\nq")
  === "Căutare pe web — aprobă o dată");
check("fallback jargon umanizat", !containsRawTech(approvalHumanSummary("necunoscut", rawDelegate)));
check("summary curat păstrat", approvalHumanSummary("necunoscut", "Ceva simplu") === "Ceva simplu");

console.log(`approval-summary: ${passed}/${passed + failed}`);
if (failed) process.exit(1);
