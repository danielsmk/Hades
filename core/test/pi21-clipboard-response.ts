#!/usr/bin/env bun
import { creeazaPunteClipboard } from "../src/clipboard-bridge.ts";
import { formateaza, stareInitiala, porneste } from "../src/response-style.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean,d="")=>{if(c){passed++;console.log(`  ✓ ${n}`)}else{failed++;console.log(`  ✗ ${n} ${d}`)}};
// 5 clipboard: timp invalid nu livreaza / nu matura; sterge tot sterge (privacy)
{
  const p=creeazaPunteClipboard();
  const c=p.creeazaCard("salut",0);
  check("5 card creat",c.ok===true,JSON.stringify(c));
  const id=c.card!.id;
  for(const t of [NaN,Infinity,-1]){
    const r=p.citeste(id,t);
    check(`5 citeste timp ${t} refuzat`,r.ok===false&&r.motiv==="timp-invalid"&&!r.continut,JSON.stringify(r));
  }
  check("5 expira NaN = [] fara stergere",p.expira(NaN).length===0);
  check("5 numar NaN nu matura",p.numarCarduriActive(NaN)===1);
  check("5 citire valida dupa refuzuri",p.citeste(id,1000).ok===true);
  const ch=p.sterge(id,NaN);
  check("5 sterge timp invalid tot sterge",ch!==null&&ch.continutSters===true&&ch.expiratLa===null,JSON.stringify(ch));
  check("5 dupa stergere card disparut",p.citeste(id,1000).ok===false);
}
// 6 response: campuri non-string = ignorate, fara crash
{
  let r:any,err="";
  try{ r=formateaza(stareInitiala(),{concluzie:42,cifraCheie:null,pasUrmator:{},detaliu:["x"]} as any,1000); }catch(e:any){ err=e.message; }
  check("6 non-string fara crash, linii goale",!err&&r.linii.length===0,err+JSON.stringify(r));
  const activ=porneste(stareInitiala(),0);
  let r2:any; err="";
  try{ r2=formateaza(activ,{concluzie:"Gata",cifraCheie:7,detaliu:9} as any,1000); }catch(e:any){ err=e.message; }
  check("6 mod oboseala: string pastrat, non-string ignorat",!err&&r2.linii.length===1&&r2.linii[0]==="Gata"&&r2.detaliuPliat===null,err+JSON.stringify(r2));
  let r3:any; err="";
  try{ r3=formateaza(stareInitiala(),null as any,1000); }catch(e:any){ err=e.message; }
  check("6 raspuns null fara crash",!err&&r3.linii.length===0,err);
  const normal=formateaza(stareInitiala(),{concluzie:"A",cifraCheie:"3"},1000);
  check("6 normal intact",normal.linii.join("|")==="A|3",JSON.stringify(normal));
}
console.log(`pi21-clipboard-response: ${passed} passed, ${failed} failed`);
process.exit(failed?1:0);
