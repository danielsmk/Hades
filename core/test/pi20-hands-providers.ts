#!/usr/bin/env bun
import { hashInventar, repetaSecventa } from "../src/hands-rehearsal.ts";
import { makeCallModel, ProviderBudgetTracker } from "../src/providers.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean,d="")=>{if(c){passed++;console.log(`  ✓ ${n}`)}else{failed++;console.log(`  ✗ ${n} ${d}`)}};
// 3 aprobata truthy non-boolean nu trece poarta
{
  const inventar={elemente:[{id:"a",eticheta:"OK"}]};
  const hash=hashInventar(inventar);
  for(const fals of ["false",1,{}] as any[]){
    const r=repetaSecventa({inventar,pasi:[{tintaId:"a"}],aprobare:{aprobata:fals,hashInventar:hash}});
    check(`3 aprobata=${JSON.stringify(fals)} respinsa`,r.executiePermisa===false,JSON.stringify(r));
  }
  const ok=repetaSecventa({inventar,pasi:[{tintaId:"a"}],aprobare:{aprobata:true,hashInventar:hash}});
  check("3 aprobata=true trece",ok.executiePermisa===true,JSON.stringify(ok));
}
// 4 usage invalid nu ocoleste bugetul; record non-finit clamp
{
  const day=new Date("2026-12-21T10:00:00Z");
  const tracker=new ProviderBudgetTracker(()=>day);
  tracker.record("p",NaN,day); tracker.record("p",Infinity,day);
  check("4 record NaN/Infinity = finit",Number.isFinite(tracker.usedToday("p",day)),String(tracker.usedToday("p",day)));
  const provider:any={id:"p",kind:"cloud",baseUrl:"https://api.example/v1",model:"m",apiKeyEnv:"K",contextTokens:1000,budgetDailyTokens:10,enabled:true};
  const msgs:any=[{role:"user",content:"salut lume acesta este un mesaj de test"}];
  const opts:any={tools:[],signal:new AbortController().signal,maxTokens:64,callbacks:{onToken:()=>{},onReasoning:()=>{},onToolCallBegin:()=>{},onToolCallDelta:()=>{}}};
  for(const usage of [{total_tokens:-100},{total_tokens:"bogus"},{prompt_tokens:NaN,completion_tokens:-5,total_tokens:NaN}]){
    const budgets=new ProviderBudgetTracker(()=>day);
    const payload={choices:[{message:{content:"raspuns de test suficient de lung"},finish_reason:"stop"}],usage};
    const fetchFn:any=async()=>({ok:true,status:200,headers:{get:()=>"application/json"},
      text:async()=>JSON.stringify(payload),
      json:async()=>payload,body:null});
    const r=await makeCallModel(provider,fetchFn,{env:{K:"x"},budgets,now:day,stream:false})(msgs,opts);
    check(`4 usage ${JSON.stringify(usage)} -> total finit >0`,Number.isFinite(r.usage.totalTokens)&&r.usage.totalTokens>0,JSON.stringify(r.usage));
    check("4 bugetul inregistreaza finit >0",Number.isFinite(budgets.usedToday("p",day))&&budgets.usedToday("p",day)>0,String(budgets.usedToday("p",day)));
  }
}
console.log(`pi20-hands-providers: ${passed} passed, ${failed} failed`);
process.exit(failed?1:0);
