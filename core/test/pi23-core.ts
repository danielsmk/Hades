#!/usr/bin/env bun
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MeowCore, sanitizePayload } from "../src/core.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean,d="")=>{if(c){passed++;console.log(`  ✓ ${n}`)}else{failed++;console.log(`  ✗ ${n} ${d}`)}};
const mkCore=(state:any)=>{
  const dir=mkdtempSync(join(tmpdir(),"pi23-core-"));
  const sb=join(dir,"sandbox"); mkdirSync(sb,{recursive:true});
  writeFileSync(join(dir,"state.json"),JSON.stringify(state));
  const core=new MeowCore({dataDir:dir,sandboxDir:sb,modelBaseUrl:"http://127.0.0.1:9/v1",model:"heretic-9b",forceMock:true,approvalTimeoutMs:60000});
  return {core,dir};
};
const mission={id:"m-pi23",text:"misiune pi23",state:"done",queued_at:"2026-12-21T00:00:00.000Z"};
// 5 approvals/queue non-array nu pierd misiunile
{
  const {core}=mkCore({missions:[mission],approvals:{},queue:{}});
  const missions=(core as any).missions as Map<string,any>;
  check("5 misiunea restaurata cu approvals obiect",missions.has("m-pi23"),[...missions.keys()].join(","));
  check("5 fara state_load_error",!(core as any).events.tail(50).some((e:any)=>e.type==="core:state_load_error"));
  core.close();
}
{
  const {core}=mkCore({queue:{},approvals:[]});
  check("5 queue obiect nu arunca, zero misiuni",(core as any).missions.size===0);
  core.close();
}
// 6 aprobare pending expires_at invalid -> expirata la restart
{
  const ap={id:"ap-pi23",mission_id:"m-pi23",tool:"job_create",digest:"d1",status:"pending",
    expires_at:"garbage",args:{},created_at:"2026-12-21T00:00:00.000Z",summary:"x"};
  const {core}=mkCore({missions:[mission],approvals:[ap]});
  check("6 aprobare invalida nerestaurata ca pending",core.approvalDetail("ap-pi23")===null,
    JSON.stringify(core.approvalDetail("ap-pi23")));
  check("6 eveniment approval:timeout emis",
    (core as any).events.tail(50).some((e:any)=>e.type==="approval:timeout"&&e.caused_by==="ap-pi23"),
    JSON.stringify((core as any).events.tail(50).map((e:any)=>e.type)));
  core.close();
}
// 7 sanitizePayload cheie continut non-string redactata
{
  const out:any=sanitizePayload({text:{deep:"parola-123"},output:["secret-456"],message:12345,ok:"vizibil"});
  const s=JSON.stringify(out);
  check("7 obiect sub text nu scurge",!s.includes("parola-123"),s);
  check("7 array sub output nu scurge",!s.includes("secret-456"),s);
  check("7 numar sub message redactat",out.message===undefined&&s.includes("message"),s);
  check("7 cheie normala ramane",out.ok==="vizibil",s);
  const str:any=sanitizePayload({text:"salut"});
  check("7 string continut -> text_len",str.text_len===5&&str.text===undefined,JSON.stringify(str));
}
console.log(`pi23-core: ${passed} passed, ${failed} failed`);
process.exit(failed?1:0);
