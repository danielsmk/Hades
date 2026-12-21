#!/usr/bin/env bun
import { scaneazaLipire } from "../src/paste-guard.ts";
import { RegistruSesiuni } from "../src/concurrent-sessions.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean,d="")=>{if(c){passed++;console.log(`  ✓ ${n}`)}else{failed++;console.log(`  ✗ ${n} ${d}`)}};
// 5 suprapunere: coada secretului nu ramane in clar
{
  const r=scaneazaLipire("4111 1111 1111 1111-ABCDEFGHIJKLMNOPQRSTUVWXYZ");
  check("5 coada entropie mascata",!r.textMascat!.includes("ABCDEFGHIJKLMNOPQRSTUVWXYZ"),r.textMascat!);
  check("5 card mascat",!r.textMascat!.includes("4111"),r.textMascat!);
  const simplu=scaneazaLipire("card 4111 1111 1111 1111 gata");
  check("5 card simplu mascat, rest intact",!simplu.textMascat!.includes("4111")&&simplu.textMascat!.includes("gata"),simplu.textMascat!);
}
// 6 restaureaza ceas non-finit respins; ceas inapoi clamp la salvatLaMs
{
  const reg=new RegistruSesiuni();
  reg.deschide("s","o",0,1000);
  const snap=reg.snapshot(2000); // salvatLaMs=2000, lease expirat la 1000
  const nan=RegistruSesiuni.restaureaza(snap,NaN);
  check("6 restaureaza NaN respins",nan.ok===false,JSON.stringify(nan));
  const inf=RegistruSesiuni.restaureaza(snap,Infinity);
  check("6 restaureaza Infinity respins",inf.ok===false,JSON.stringify(inf));
  const inapoi=RegistruSesiuni.restaureaza(snap,500);
  check("6 ceas inapoi: ok cu clamp",inapoi.ok===true,JSON.stringify(inapoi));
  if(inapoi.ok){
    check("6 lease expirat la salvare nu renaste",inapoi.expirate.includes("s"),JSON.stringify(inapoi.expirate));
    const citit=inapoi.registru.citeste("s");
    check("6 citeste activ=false",citit.ok&&citit.activ===false,JSON.stringify(citit));
  }
}
console.log(`pi20-paste-concurrent: ${passed} passed, ${failed} failed`);
process.exit(failed?1:0);
