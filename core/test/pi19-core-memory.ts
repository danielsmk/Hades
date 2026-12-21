#!/usr/bin/env bun
import { mkdtempSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MeowCore } from "../src/core.ts";
import { MemoryStore } from "../src/memory.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean,d="")=>{if(c){passed++;console.log(`  ✓ ${n}`)}else{failed++;console.log(`  ✗ ${n} ${d}`)}};
const tmp=(p:string)=>mkdtempSync(join(tmpdir(),p));
// 1 replay aprobare expune exec_state
{
  const dir=tmp("pi19-core-"); const sb=join(dir,"sandbox"); mkdirSync(sb,{recursive:true});
  const core=new MeowCore({dataDir:dir,sandboxDir:sb,modelBaseUrl:"http://127.0.0.1:9/v1",model:"heretic-9b",forceMock:true,approvalTimeoutMs:60000});
  const ap=core.proposeJob("job pi19","fă ceva",60,"op-pi19-1");
  const d1:any=core.decideApproval(ap.id,ap.digest,"approve");
  check("1 decide ok",d1.ok===true,JSON.stringify(d1));
  const d2:any=core.decideApproval(ap.id,ap.digest,"approve");
  check("1 replay ok+replayed",d2.ok===true&&d2.replayed===true,JSON.stringify(d2));
  check("1 replay poartă exec_state string",typeof d2.exec_state==="string"&&d2.exec_state.length>0,JSON.stringify(d2));
  core.close();
}
// 2 confidence validat la propose
{
  const store=new MemoryStore(tmp("pi19-mem-"));
  const p1=store.propose({text:"Fapt pi19 unu",confidence:NaN});
  check("2 NaN -> finit în [0,1]",Number.isFinite(p1.confidence)&&p1.confidence>=0&&p1.confidence<=1,String(p1.confidence));
  const p2=store.propose({text:"Fapt pi19 doi diferit",confidence:50});
  check("2 50 -> <=1",p2.confidence<=1,String(p2.confidence));
  const p3=store.propose({text:"Fapt pi19 trei altul",confidence:-2});
  check("2 -2 -> >=0",p3.confidence>=0,String(p3.confidence));
  const p4=store.propose({text:"Fapt pi19 patru nou",confidence:0.5});
  check("2 0.5 neschimbat",p4.confidence===0.5,String(p4.confidence));
}
console.log(`pi19-core-memory: ${passed} passed, ${failed} failed`);
process.exit(failed?1:0);
