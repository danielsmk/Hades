#!/usr/bin/env bun
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MemoryStore } from "../src/memory.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean,d="")=>{if(c){passed++;console.log(`  ✓ ${n}`)}else{failed++;console.log(`  ✗ ${n} ${d}`)}};
const seed=(dir:string,id:string,conf:string,text:string)=>{
  const mem=join(dir,"memory"); mkdirSync(mem,{recursive:true});
  writeFileSync(join(mem,`${id}.md`),
`---
id: ${id}
type: fact
confidence: ${conf}
source: test
tier: internal
veracity: likely_true
created_at: 2026-12-21T00:00:00.000Z
updated_at: 2026-12-21T00:00:00.000Z
valid_at: 2026-12-21T00:00:00.000Z
invalid_at: 
valid_until: 
superseded_by: 
access_count: 0
pinned: false
anchored: false
alpha: 1
beta: 1
corroboration_count: 0
version: 1
---

${text}
`);
};
// 3 confidence invalid la load -> 0.7 / clamp
{
  const dir=mkdtempSync(join(tmpdir(),"pi23-mem-"));
  seed(dir,"nan1","NaN","Fapt alfa despre mere rosii");
  seed(dir,"inf1","Infinity","Fapt beta despre pere verzi");
  seed(dir,"gol1","","Fapt gama despre prune mov");
  seed(dir,"mare1","2","Fapt delta despre nuci coapte");
  seed(dir,"mic1","-1","Fapt epsilon despre struguri dulci");
  seed(dir,"ok1","0.42","Fapt zeta despre cirese acre");
  const store=new MemoryStore(dir,{fts:false});
  const byId=new Map(store.all().map((r:any)=>[r.id,r.confidence]));
  check("3 NaN -> 0.7",byId.get("nan1")===0.7,String(byId.get("nan1")));
  check("3 Infinity -> 0.7",byId.get("inf1")===0.7,String(byId.get("inf1")));
  check("3 gol -> 0.7",byId.get("gol1")===0.7,String(byId.get("gol1")));
  check("3 2 -> clamp 1",byId.get("mare1")===1,String(byId.get("mare1")));
  check("3 -1 -> clamp 0",byId.get("mic1")===0,String(byId.get("mic1")));
  check("3 0.42 neschimbat",byId.get("ok1")===0.42,String(byId.get("ok1")));
  store.close();
}
// 4 merge pe target cu confidence NaN in fisier -> finit 0.75
{
  const dir=mkdtempSync(join(tmpdir(),"pi23-merge-"));
  seed(dir,"tinta1","NaN","Lord bea cafea dimineata devreme");
  const store=new MemoryStore(dir,{fts:false});
  const p=store.propose({text:"Lord bea cafea dimineata devreme"});
  check("4 propunere merge",p.kind==="merge",p.kind);
  const r=store.applyProposal(p.id);
  const t=store.all().find((x:any)=>x.id==="tinta1");
  check("4 apply ok",r.ok===true,r.detail);
  check("4 confidence finit 0.75 dupa merge",t?.confidence===0.75,String(t?.confidence));
  store.close();
}
console.log(`pi23-memory: ${passed} passed, ${failed} failed`);
process.exit(failed?1:0);
