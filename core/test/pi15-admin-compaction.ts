const { parseAdminArgs } = await import("../src/admin-device.ts").catch(()=>({parseAdminArgs:undefined as any}));
import { creeazăCompactator } from "../src/compaction-receipt.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean)=>{ if(c){passed++;console.log("  ok",n);}else{failed++;console.log("  FAIL",n);} };
// admin-device: parse pur, fail-closed
check("parseAdminArgs exportat", typeof parseAdminArgs==="function");
if(typeof parseAdminArgs==="function"){
  const ok=parseAdminArgs(["--data","d","--name","pi","--scope","local","--perms","read,propose","--token-out","/tmp/t"]);
  check("parse valid", !ok.eroare && ok.name==="pi" && ok.scope==="local" && ok.tokenOut==="/tmp/t"
    && JSON.stringify(ok.perms)===JSON.stringify(["read","propose"]));
  const lipsa=parseAdminArgs(["--name","--scope","local","--token-out","/tmp/t"]);
  check("flag fara valoare = eroare numita", !!lipsa.eroare && lipsa.eroare.includes("--name"));
  const scope=parseAdminArgs(["--scope","locl","--token-out","/tmp/t"]);
  check("scope typo = eroare, nu cloud tacut", !!scope.eroare && scope.eroare.includes("--scope"));
  const fara=parseAdminArgs(["--name","pi"]);
  check("token-out lipsa = eroare", !!fara.eroare && fara.eroare.includes("--token-out"));
  const nec=parseAdminArgs(["--token-out","/tmp/t","--bogus","x"]);
  check("flag necunoscut = eroare numita", !!nec.eroare && nec.eroare.includes("--bogus"));
}
// compaction: acum invalid nu polueaza arhiva
{
  let t=NaN;
  const c=creeazăCompactator({acum:()=>t});
  let aruncat=false;
  try{ c.compactează([{id:"f1",fel:"text",conținut:"abc",soartă:"păstrat"}]); }catch{ aruncat=true; }
  check("acum NaN arunca", aruncat);
  check("nicio chitanta inregistrata", c.chitanțe().length===0);
  t=Date.now();
  const ch=c.compactează([{id:"f1",fel:"text",conținut:"abc",soartă:"păstrat"}]);
  check("retry cu acelasi id reuseste (arhiva nepoluata)", ch.total===1 && c.restaurează("f1")==="abc");
  const c2=creeazăCompactator({acum:()=>Infinity});
  let a2=false; try{ c2.compactează([{id:"x",fel:"text",conținut:"y",soartă:"păstrat"}]); }catch{ a2=true; }
  check("acum Infinity arunca fara stare", a2 && c2.chitanțe().length===0);
}
console.log(`pi15-admin-compaction: ${passed}/${passed+failed}`);
if(failed) process.exit(1);
