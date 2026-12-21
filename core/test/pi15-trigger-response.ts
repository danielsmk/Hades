import { TriggerEngine } from "../src/triggers.ts";
import { ProbeRegistry } from "../src/probe-registry.ts";
import { evaluateWithProbe } from "../src/trigger-probe.ts";
import { formateaza, porneste, stareInitiala } from "../src/response-style.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean)=>{ if(c){passed++;console.log("  ok",n);}else{failed++;console.log("  FAIL",n);} };
// trigger-probe: deferred marcat blockedByProbe
{
  const T=new Date(2026,11,21,3,0,0).getTime(); // 03:00, in quiet 22-7
  const rules=[{id:"r1",kind:"device-online" as const,subject:"S20",proposalTitle:"x {subject}",
    quietHours:{startHour:22,endHour:7}}];
  const reg=new ProbeRegistry();
  reg.register({id:"p1",label:"P",claim:"c"});
  const out=evaluateWithProbe(new TriggerEngine(rules),reg,"p1",{id:"e1",kind:"device-online",subject:"S20"},T);
  check("deferred exista in quiet", out.deferred.length===1);
  check("deferred marcat blockedByProbe", (out.deferred[0] as any)?.blockedByProbe===true
    && (out.deferred[0] as any)?.probeState==="never-proven");
  const reg2=new ProbeRegistry();
  reg2.register({id:"p1",label:"P",claim:"c"});
  reg2.record("p1",{outcome:"pass",evidence:"ok",source:"t",at:T-1000});
  const out2=evaluateWithProbe(new TriggerEngine(rules),reg2,"p1",{id:"e2",kind:"device-online",subject:"S20"},T);
  check("deferred proven: blockedByProbe false", (out2.deferred[0] as any)?.blockedByProbe===false);
}
// response-style: cifraCheie cu newline nu sparge max 3 linii, numerele raman
{
  const stare=porneste(stareInitiala(),1000);
  const f=formateaza(stare,{concluzie:"Gata",cifraCheie:"60/61\n0 regresii",pasUrmator:"Aproba"},2000);
  check("max 3 linii reale", f.linii.join("\n").split("\n").length<=3);
  check("numerele pastrate", f.linii.some(l=>l.includes("60/61")&&l.includes("0 regresii")));
  const f2=formateaza(stare,{concluzie:"x",cifraCheie:"  42  ",pasUrmator:"y"},2000);
  check("cifra simpla neatinsa", f2.linii.includes("42"));
}
console.log(`pi15-trigger-response: ${passed}/${passed+failed}`);
if(failed) process.exit(1);
