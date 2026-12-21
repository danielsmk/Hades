#!/usr/bin/env bun
import { construieșteManifest, dovedeșteScop } from "../src/scope-proof.ts";
import { esteFisierInstructiuni, scaneazaPachet } from "../src/quarantine-scanner.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean,d="")=>{if(c){passed++;console.log(`  ✓ ${n}`)}else{failed++;console.log(`  ✗ ${n} ${d}`)}};
// 9 NUL în cale
{
  let err:any=null; try{construieșteManifest([{cale:"src/a\0evil.ts",conținut:"x"}]);}catch(e){err=e}
  check("9 manifest cale NUL refuzată",err!==null,String(err));
  err=null; try{dovedeșteScop({scopPermis:["src"],înainte:[],după:[{cale:"src/a\0evil.ts",hash:"a".repeat(64)}]});}catch(e){err=e}
  check("9 dovadă cale NUL refuzată/aruncă",err!==null,String(err));
  const m=construieșteManifest([{cale:"src/a.ts",conținut:"x"}]);
  check("9 cale normală ok",m.length===1&&m[0].cale==="src/a.ts");
}
// 10 backslash instrucțiuni
{
  check("10 a\\AGENTS.md = instrucțiuni",esteFisierInstructiuni("a\\AGENTS.md")===true);
  check("10 a\\system-prompt.md = instrucțiuni",esteFisierInstructiuni("a\\system-prompt.md")===true);
  check("10 a/AGENTS.md rămâne",esteFisierInstructiuni("a/AGENTS.md")===true);
  check("10 a\\cod.ts nu e instrucțiuni",esteFisierInstructiuni("a\\cod.ts")===false);
  const scan=scaneazaPachet([{cale:"x\\AGENTS.md",continut:"salut"}],Date.now());
  check("10 pachet backslash în carantină",scan.fisiere[0].carantina===true&&scan.instructiuni.length===1,JSON.stringify(scan.instructiuni));
}
console.log(`pi19-scope-quarantine: ${passed} passed, ${failed} failed`);
process.exit(failed?1:0);
