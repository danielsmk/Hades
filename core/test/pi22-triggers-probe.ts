#!/usr/bin/env bun
import { TriggerEngine } from "../src/triggers.ts";
import { ProbeRegistry } from "../src/probe-registry.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean,d="")=>{if(c){passed++;console.log(`  ✓ ${n}`)}else{failed++;console.log(`  ✗ ${n} ${d}`)}};
const regula=(extra:any)=>({id:"r1",kind:"webhook" as const,subject:"*",proposalTitle:"T {subject}",...extra});
const ev=(id:string)=>({id,kind:"webhook" as const,subject:"s"});
const NOW=Date.UTC(2026,11,21,12,0,0);
{
  const e=new TriggerEngine([regula({maxPerDay:NaN})]);
  const o=e.evaluate(ev("e1"),NOW);
  check("4 maxPerDay NaN blocat daily-cap", o.proposals.length===0&&o.suppressed.some(s=>s.reason==="daily-cap"), JSON.stringify(o));
}
{
  const e=new TriggerEngine([regula({cooldownMs:NaN})]);
  const o=e.evaluate(ev("e1"),NOW);
  check("4 cooldown NaN blocat cooldown", o.proposals.length===0&&o.suppressed.some(s=>s.reason==="cooldown"), JSON.stringify(o));
}
{
  const e=new TriggerEngine([regula({maxPerDay:-1})]);
  check("4 maxPerDay negativ blocat", e.evaluate(ev("e1"),NOW).proposals.length===0);
  const e2=new TriggerEngine([regula({cooldownMs:Infinity})]);
  check("4 cooldown Infinity blocat", e2.evaluate(ev("e1"),NOW).proposals.length===0);
  const e3=new TriggerEngine([regula({maxPerDay:2,cooldownMs:0})]);
  check("4 regula valida declanseaza", e3.evaluate(ev("e1"),NOW).proposals.length===1);
}
{
  const reg=new ProbeRegistry();
  reg.register({id:"cap1",label:"Cap",claim:"face x"});
  const at=Date.now()-1000;
  check("5 record pass", reg.record("cap1",{outcome:"pass",evidence:"rulat",source:"test",at})===true);
  const st=reg.status("cap1",NaN)!;
  check("5 now NaN label timp invalid", /timp invalid/i.test(st.honestLabel), st.honestLabel);
  check("5 now NaN state stale nu never-proven", st.state==="stale", st.state);
  check("5 now NaN canClaim false", reg.canClaim("cap1",NaN)===false);
  check("5 now Infinity label timp invalid", /timp invalid/i.test(reg.status("cap1",Infinity)!.honestLabel));
  const reg2=new ProbeRegistry(); reg2.register({id:"c2",label:"C2",claim:"y"});
  check("5 fara dovezi NaN never-proven", reg2.status("c2",NaN)!.state==="never-proven");
  check("5 now valid proven", reg.status("cap1",at+2000)!.state==="proven");
}
console.log(`pi22-triggers-probe: ${passed} passed, ${failed} failed`);
process.exit(failed?1:0);
