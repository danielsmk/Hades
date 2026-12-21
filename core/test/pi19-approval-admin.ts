#!/usr/bin/env bun
import { approvalHumanSummary } from "../src/approval-summary.ts";
import { parseAdminArgs } from "../src/admin-device.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean,d="")=>{if(c){passed++;console.log(`  ✓ ${n}`)}else{failed++;console.log(`  ✗ ${n} ${d}`)}};
// 7 control în rezumat
{
  const s=approvalHumanSummary("necunoscut","a\rb");
  check("7 fără \\r",!s.includes("\r"),JSON.stringify(s));
  const s2=approvalHumanSummary("necunoscut","prima\u2028a doua");
  check("7 tăiat la U+2028",!s2.includes("a doua")&&!s2.includes("\u2028"),JSON.stringify(s2));
  const s3=approvalHumanSummary("necunoscut","x\u0007y");
  check("7 fără BEL",!s3.includes("\u0007"),JSON.stringify(s3));
  check("7 text curat neschimbat",approvalHumanSummary("necunoscut","Salut lume")==="Salut lume");
}
// 8 --perms gol explicit
{
  const r1:any=parseAdminArgs(["--scope","local","--perms",""]);
  check("8 --perms gol = eroare numită",typeof r1.eroare==="string"&&/perms/i.test(r1.eroare),JSON.stringify(r1));
  const r2:any=parseAdminArgs(["--perms"," , "]);
  check("8 --perms virgule = eroare",typeof r2.eroare==="string"&&/perms/i.test(r2.eroare),JSON.stringify(r2));
  const ok=parseAdminArgs(["--scope","cloud","--perms","read,propose"]);
  check("8 perms valide ok",ok.perms.join(",")==="read,propose",JSON.stringify(ok));
  const fara=parseAdminArgs(["--scope","cloud"]);
  check("8 fără --perms rămâne gol (default la creare)",fara.perms.length===0);
}
console.log(`pi19-approval-admin: ${passed} passed, ${failed} failed`);
process.exit(failed?1:0);
