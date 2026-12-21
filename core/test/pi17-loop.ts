
import assert from "./assert-shim.ts";
import { runSotaLoop } from "../src/loop.ts";
let n=0; const check=(name:string,cond:boolean,extra="")=>{n++;assert.ok(cond,`${name} ${extra}`);console.log(`ok ${n} - ${name}`);};
const finalRes=(txt:string)=>({text:txt,toolCalls:[{id:"1",name:"final_answer",arguments:{answer:txt}}],finishReason:"tool_calls",usage:{promptTokens:1,completionTokens:1,totalTokens:2}});
function deps(models:any[],extra:any={}):any{return{models,cwd:"/tmp",bus:{emit(){},subscribe(){return()=>{}}},
 toolExecutor:async()=>({output:"",isError:false,durationMs:0}),toolRegistry:{get:()=>undefined,list:()=>[]},
 toolSelector:{selectTools:async()=>[],alwaysAvailable:()=>[]},
 compaction:{settings:{keepRecentTokens:1,reserveTokens:1},prepare:()=>undefined,generateSummary:async()=>{throw new Error("x")},shouldCompact:()=>false},
 budget:{limit:1e9,used:0,remaining:1e9,exhausted:false,warningLevel:"normal",consume(){},estimate:()=>1},
 permissionGate:{check:async()=>({allowed:true})},
 recovery:{classifyError:()=>({classification:"retryable",retryDelayMs:0})},...extra};}
// 1 fallback cheama modelul 2, nu acelasi model1
let c1=0,c2=0;
const m1={name:"m1",charsPerToken:4,maxContextTokens:100000,callModel:async()=>{c1++;throw new Error("ECONNRESET");}};
const m2={name:"m2",charsPerToken:4,maxContextTokens:100000,callModel:async()=>{c2++;return finalRes("de la m2");}};
const r1=await runSotaLoop(deps([m1,m2]),"salut");
check("fallback: m1 incercat de 3 ori",c1===3,`c1=${c1}`);
check("fallback: m2 chemat o data",c2===1,`c2=${c2}`);
check("fallback: rezultat final de la m2",r1.stopReason==="final_answer"&&r1.text==="de la m2",JSON.stringify(r1));
// 2 limite invalide => default
let c3=0,seenMax=0;
const m3={name:"m3",charsPerToken:4,maxContextTokens:100000,callModel:async(_m:any,o:any)=>{c3++;seenMax=o.maxTokens;return finalRes("ok");}};
const r2=await runSotaLoop(deps([m3],{maxTurns:-1,maxOutputTokens:-5}),"salut");
check("maxTurns negativ => default, model chemat",c3===1&&r2.stopReason==="final_answer",`c3=${c3} ${r2.stopReason}`);
check("maxOutputTokens negativ => 2048 la model",seenMax===2048,`seen=${seenMax}`);
let c4=0,seen4=0;
const m4={name:"m4",charsPerToken:4,maxContextTokens:100000,callModel:async(_m:any,o:any)=>{c4++;seen4=o.maxTokens;return finalRes("ok");}};
await runSotaLoop(deps([m4],{maxTurns:Infinity,maxOutputTokens:NaN}),"salut");
check("maxTurns Infinity + maxTokens NaN => model chemat, 2048",c4===1&&seen4===2048,`c4=${c4} seen=${seen4}`);
console.log(`pi17-loop: ${n}/${n}`);
