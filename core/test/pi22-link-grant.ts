#!/usr/bin/env bun
import { verificaLink } from "../src/link-check.ts";
import { creeazaGrant, stareGrant, folosesteGrant } from "../src/expiring-grant.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean,d="")=>{if(c){passed++;console.log(`  ✓ ${n}`)}else{failed++;console.log(`  ✗ ${n} ${d}`)}};
const r1=await verificaLink("https://example.ro",{fetchFn:undefined as any});
check("10 fetchFn lipsa neverificat", r1.stare==="neverificat", JSON.stringify(r1));
check("10 motiv configurare nu retea", /configurare|fetchFn/i.test(r1.motiv)&&!/rețea/i.test(r1.motiv), r1.motiv);
const r2=await verificaLink("https://example.ro",{fetchFn:null as any});
check("10 fetchFn null motiv configurare", /configurare|fetchFn/i.test(r2.motiv), r2.motiv);
const r3=await verificaLink("https://example.ro",{fetchFn:async()=>({status:200,titlu:"Ok"})});
check("10 fetch valid viu", r3.stare==="viu", JSON.stringify(r3));
const g=creeazaGrant({id:"g1",scope:["fisiere:citire"],ttlMs:60000,maxFolosiri:3,acumMs:1000});
check("12 grant creat", g.creat===true);
if(g.creat){
  const nan={...g.grant,expiraLaMs:NaN};
  check("12 expiraLaMs NaN stare expirat", stareGrant(nan,2000).stare==="expirat", stareGrant(nan,2000).stare);
  check("12 expiraLaMs NaN folosire refuzata", folosesteGrant(nan,"fisiere:citire",2000).permis===false);
  const inf={...g.grant,expiraLaMs:Infinity};
  check("12 expiraLaMs Infinity expirat", stareGrant(inf,2000).stare==="expirat");
  check("12 grant valid activ", stareGrant(g.grant,2000).stare==="activ");
  check("12 folosire valida permisa", folosesteGrant(g.grant,"fisiere:citire",2000).permis===true);
}
console.log(`pi22-link-grant: ${passed} passed, ${failed} failed`);
process.exit(failed?1:0);
