import { umanizeazăEroare } from "../src/error-humanizer.ts";
import { arbitreazaVram } from "../src/vram-arbiter.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean)=>{ if(c){passed++;console.log("  ok",n);}else{failed++;console.log("  FAIL",n);} };
check("model+fetch failed -> model", umanizeazăEroare("model not loaded: fetch failed").fel==="model-neîncărcat");
check("fetch failed pur -> relay", umanizeazăEroare("fetch failed").fel==="relay-jos");
check("ECONNREFUSED -> relay", umanizeazăEroare("ECONNREFUSED 127.0.0.1").fel==="relay-jos");
check("CUDA OOM -> model", umanizeazăEroare("CUDA out of memory").fel==="model-neîncărcat");
for(const q of ["__proto__","toString","constructor","hasOwnProperty"]){
  const r=arbitreazaVram({parametriMiliarde:9,cuantizare:q as any,contextTokeni:1000,kvBytesPerToken:1000});
  check(`cuantizare ${q}: riscant, fara NaN`, r.verdict==="riscant" && r.estimareGB===undefined
    && r.detalii.greutatiGB===undefined && r.necunoscute.length>0);
}
const ok=arbitreazaVram({parametriMiliarde:9,cuantizare:"q4",contextTokeni:8192,kvBytesPerToken:100000});
check("cuantizare legitima neatinsa", ok.verdict==="sigur" && typeof ok.estimareGB==="number");
console.log(`pi15-error-vram: ${passed}/${passed+failed}`);
if(failed) process.exit(1);
