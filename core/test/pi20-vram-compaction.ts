#!/usr/bin/env bun
import { arbitreazaVram } from "../src/vram-arbiter.ts";
import { creeazăCompactator } from "../src/compaction-receipt.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean,d="")=>{if(c){passed++;console.log(`  ✓ ${n}`)}else{failed++;console.log(`  ✗ ${n} ${d}`)}};
// 7 buget 0 explicit onorat; rezerva/overhead 0 explicit
{
  const zero=arbitreazaVram({parametriMiliarde:7,cuantizare:"q4",contextTokeni:1000,kvBytesPerToken:1000,bugetGB:0});
  check("7 bugetGB 0 = nu-incapa, buget raportat 0",zero.verdict==="nu-incapa"&&zero.bugetGB===0,JSON.stringify(zero));
  const faraRezerva=arbitreazaVram({dimensiuneModelGB:7.9,contextTokeni:1000,kvBytesPerToken:1000,bugetGB:8,rezervaGB:0,overheadGB:0});
  check("7 rezerva+overhead 0 explicite = sigur la limita",faraRezerva.verdict==="sigur"&&faraRezerva.detalii.overheadGB===0,JSON.stringify(faraRezerva));
  const implicit=arbitreazaVram({parametriMiliarde:7,cuantizare:"q4",contextTokeni:1000,kvBytesPerToken:1000});
  check("7 fara buget = implicit 8, sigur",implicit.bugetGB===8&&implicit.verdict==="sigur",JSON.stringify(implicit));
}
// 8 ceas finit in afara intervalului Date: respins inainte de mutatie
{
  let t=1e20;
  const c=creeazăCompactator({acum:()=>t});
  let err:Error|null=null;
  try{c.compactează([{id:"f1",fel:"text",conținut:"a",soartă:"păstrat"}])}catch(e){err=e as Error}
  check("8 ceas 1e20 arunca",!!err,String(err));
  check("8 nicio chitanta dupa esec",c.chitanțe().length===0);
  t=1000;
  const ok=c.compactează([{id:"f1",fel:"text",conținut:"a",soartă:"păstrat"}]);
  check("8 reluare cu ceas valid reuseste (arhiva curata)",ok.total===1&&c.chitanțe().length===1,JSON.stringify(ok));
}
console.log(`pi20-vram-compaction: ${passed} passed, ${failed} failed`);
process.exit(failed?1:0);
