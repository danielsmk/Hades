#!/usr/bin/env bun
import { creeazaLedger, inregistreaza, sumarAgent, sugereazaAgent } from "../src/agent-trust.ts";
import { opreste, primeste, incearcaAprobare, stareInitiala } from "../src/driving-mode.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean,d="")=>{if(c){passed++;console.log(`  ✓ ${n}`)}else{failed++;console.log(`  ✗ ${n} ${d}`)}};
// 3 esantion fractionar -> implicit 5, nu sugestie pe 1 event
{
  let l=creeazaLedger();
  l=inregistreaza(l,{agent:"a",tipSarcina:"t",rezultat:"aprobat",la:0} as any);
  const s=sugereazaAgent(l,"t",{esantionMinim:0.5});
  check("3 0.5 nu sugereaza pe 1 event",s.sugestie===null,JSON.stringify(s));
  check("3 incredere esantion mic",/eșantion mic/.test(s.incredere),s.incredere);
  const s2=sugereazaAgent(l,"t",{esantionMinim:1});
  check("3 intreg 1 ramane valid",s2.sugestie==="a",JSON.stringify(s2));
  const sum=sumarAgent(l,"a","t",2.5);
  check("3 sumar 2.5 -> esantionMic (implicit 5)",sum.esantionMic===true,JSON.stringify(sum));
}
// 7 event null/non-obiect sarit in sumar + sugereaza
{
  const l={evenimente:[null,"x",42,{agent:"a",tipSarcina:"t",rezultat:"aprobat",la:0}]} as any;
  let sum:any,err="";
  try{ sum=sumarAgent(l,"a"); }catch(e:any){ err=e.message; }
  check("7 sumar nu crapa pe null",!err&&sum.aprobate===1,err+JSON.stringify(sum));
  let sug:any; err="";
  try{ sug=sugereazaAgent(l,"t"); }catch(e:any){ err=e.message; }
  check("7 sugereaza nu crapa pe null",!err&&sug.clasament.length===1,err+JSON.stringify(sug));
}
// 4 driving: parcate corupt -> refuz, activ ramane, fara crash
{
  const stare={activ:true,inceputLaMs:0,parcate:undefined} as any;
  let r:any,err="";
  try{ r=opreste(stare,1000); }catch(e:any){ err=e.message; }
  check("4 opreste nu crapa",!err,err);
  check("4 stare neschimbata activ",r?.stare===stare&&r?.stare.activ===true,JSON.stringify(r));
  check("4 eticheta stare corupta",/stare coruptă/.test(r?.eticheta??""),r?.eticheta);
  check("4 rezumat gol sigur",r?.rezumat.totalParcate===0,JSON.stringify(r?.rezumat));
  let timpInvalid:any; err="";
  try{ timpInvalid=opreste(stare,NaN); }catch(e:any){ err=e.message; }
  check("4 timp invalid + corupt nu crapa",!err&&/Refuzat/.test(timpInvalid.eticheta),err);
  let prim:any; err="";
  try{ prim=primeste(stare,{id:"x",titlu:"t",urgenta:"mare",marime:"mare",detaliu:"d"} as any,1000); }catch(e:any){ err=e.message; }
  check("4 primeste parcate corupt refuzat fara crash",!err&&prim.acceptat===false,err+JSON.stringify(prim));
  let apr:any; err="";
  try{ apr=incearcaAprobare(stare,{id:"x",titlu:"t",urgenta:"mare",marime:"mare",detaliu:"d"} as any,1000); }catch(e:any){ err=e.message; }
  check("4 incearcaAprobare corupt refuzat",!err&&apr.permis===false,err+JSON.stringify(apr));
  const normal=opreste({...stareInitiala(),activ:true,inceputLaMs:0},1000);
  check("4 oprire normala ok",normal.stare.activ===false&&normal.rezumat.totalParcate===0,JSON.stringify(normal));
}
console.log(`pi21-trust-driving: ${passed} passed, ${failed} failed`);
process.exit(failed?1:0);
