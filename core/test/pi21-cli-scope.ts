#!/usr/bin/env bun
import { parseArgs } from "../src/cli.ts";
import { dovedeșteScop, construieșteManifest } from "../src/scope-proof.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean,d="")=>{if(c){passed++;console.log(`  ✓ ${n}`)}else{failed++;console.log(`  ✗ ${n} ${d}`)}};
const H="a".repeat(64);
// 1 cli: flag fara valoare nu arde comanda (doar inainte de cmd)
{
  const r=parseArgs(["--url","recall","x"]);
  check("1 eroare numita",r.eroare==="flagul --url cere o valoare",JSON.stringify(r));
  check("1 comanda pastrata",r.cmd==="recall"&&r.rest[0]==="x",JSON.stringify(r));
  check("1 url neconsumat",r.opts.url===undefined,JSON.stringify(r));
  const dupa=parseArgs(["propose","--type","recall","fapt"]);
  check("1 valoare recall dupa cmd legitima",!dupa.eroare&&dupa.opts.type==="recall"&&dupa.cmd==="propose",JSON.stringify(dupa));
  const normal=parseArgs(["--url","http://127.0.0.1:8890","manifest"]);
  check("1 url normal ok",!normal.eroare&&normal.cmd==="manifest",JSON.stringify(normal));
}
// 2 scope: afirmatii non-boolean = throw, nu verde fals
{
  const baza={scopPermis:["a"],înainte:[],după:[{cale:"a",hash:H}],evenimente:[]};
  for(const af of [{zeroCloud:"nu"},{zeroMesaje:null},{zeroJoburi:1},"x",[]] as any[]){
    let arunca=false,msg="";
    try{ dovedeșteScop({...baza,afirmații:af} as any); }catch(e:any){ arunca=true; msg=e.message; }
    check(`2 afirmatii invalide ${JSON.stringify(af)} throw`,arunca&&/Afirmații invalide/.test(msg),msg);
  }
  const ok=dovedeșteScop({...baza,afirmații:{zeroCloud:true}} as any);
  check("2 boolean valid verde",ok.ok===true,JSON.stringify(ok));
  check("2 chei extra ignorate",dovedeșteScop({...baza,afirmații:{zeroCloud:true,altceva:1}} as any).ok===true);
  const fals=dovedeșteScop({...baza,afirmații:{zeroCloud:false}} as any);
  check("2 false = neafirmat, verde",fals.ok===true&&fals.afirmații.length===0,JSON.stringify(fals));
}
// 8 scope: ././ si a/./b normalizate, .. tot refuzat
{
  const r=dovedeșteScop({scopPermis:["a"],înainte:[{cale:"a",hash:H}],după:[{cale:"././a",hash:H}],afirmații:{}});
  check("8 ././a = a, ok",r.ok===true&&r.atinseÎnAfaraScopului.length===0,JSON.stringify(r));
  const m=construieșteManifest([{cale:"./x/./y",conținut:"1"}]);
  check("8 segment . interior colapsat",m[0]!.cale==="x/y",JSON.stringify(m));
  let arunca=false; try{ construieșteManifest([{cale:"a/../b",conținut:"1"}]); }catch{ arunca=true; }
  check("8 .. tot refuzat",arunca);
  let dup=false; try{ construieșteManifest([{cale:"././a",conținut:"1"},{cale:"a",conținut:"2"}]); }catch{ dup=true; }
  check("8 duplicat dupa normalizare prins",dup);
}
console.log(`pi21-cli-scope: ${passed} passed, ${failed} failed`);
process.exit(failed?1:0);
