#!/usr/bin/env bun
import { cautaInSnapshot, creeazaSnapshot } from "../src/pocket-memory.ts";
import { webFetch } from "../src/web.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean,d="")=>{if(c){passed++;console.log(`  ✓ ${n}`)}else{failed++;console.log(`  ✗ ${n} ${d}`)}};
// 9 optiuni invalide = fail-closed
{
  const snap=await creeazaSnapshot([{id:"f1",text:"alpha fapt",sursa:"test",dataMs:0}],"cheie-test",0);
  const acum=100*24*3600*1000;
  for(const opt of [{varstaStaleMs:NaN},{varstaStaleMs:-1},{limita:NaN},{limita:0},{limita:1.5}] as any[]){
    const r=await cautaInSnapshot(snap,"cheie-test","alpha",acum,opt);
    check(`9 opt ${JSON.stringify(opt)} respins`,r.ok===false&&r.rezultate.length===0,JSON.stringify(r));
  }
  const nanAcum=await cautaInSnapshot(snap,"cheie-test","alpha",NaN);
  check("9 acum NaN respins",nanAcum.ok===false,JSON.stringify(nanAcum));
  const ok=await cautaInSnapshot(snap,"cheie-test","alpha",acum);
  check("9 fara optiuni: fapt vechi = stale",ok.ok&&ok.rezultate[0]?.stare==="stale",JSON.stringify(ok));
}
// 10 opts non-finite = default, nu corp gol
{
  const fetchFn:any=async()=>({status:200,headers:{get:(h:string)=>h.toLowerCase()==="content-type"?"text/plain":null},
    body:new Response("salut").body,text:async()=>"salut"});
  for(const opt of [{maxBytes:NaN},{timeoutMs:NaN,maxBytes:Infinity},{maxRedirects:NaN}] as any[]){
    const r=await webFetch("https://example.com/x",{dnsCheck:false,fetchFn,...opt});
    check(`10 opt ${JSON.stringify(opt)} -> text intact`,r.text==="salut"&&r.truncated===false,JSON.stringify(r));
  }
}
console.log(`pi20-pocket-web: ${passed} passed, ${failed} failed`);
process.exit(failed?1:0);
