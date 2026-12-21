
import assert from "./assert-shim.ts";
import { creeazăDetectorBuclă, semnăturăEveniment } from "../src/loop-detector.ts";
import { parseazaTure } from "../src/shift-parse.ts";
let n=0; const check=(name:string,cond:boolean,extra="")=>{n++;assert.ok(cond,`${name} ${extra}`);console.log(`ok ${n} - ${name}`);};
// 7 circular / BigInt
const circ:any={a:1}; circ.self=circ;
let s1="",s2="",threw=false;
try{s1=semnăturăEveniment({unealtă:"x",argumente:circ});const circ2:any={a:1};circ2.self=circ2;s2=semnăturăEveniment({unealtă:"x",argumente:circ2});}catch{threw=true;}
check("circular: semnatura fara throw, determinista",!threw&&s1.length===16&&s1===s2,`${s1} ${s2}`);
let sb="";threw=false;try{sb=semnăturăEveniment({unealtă:"x",argumente:{v:10n}});}catch{threw=true;}
check("BigInt: semnatura fara throw",!threw&&sb.length===16,sb);
check("BigInt diferit => semnatura diferita",semnăturăEveniment({unealtă:"x",argumente:{v:11n}})!==sb);
const d=creeazăDetectorBuclă({acum:()=>1000});
check("observa circular nu arunca",d.observă({unealtă:"x",argumente:circ}).repetări===1);
// 8 ceas invalid
let t=1000; const d2=creeazăDetectorBuclă({acum:()=>t});
d2.observă({unealtă:"y"}); t=NaN; let err:any=null;
try{d2.observă({unealtă:"y"});}catch(e){err=e;}
check("ceas NaN: throw numit, nu RangeError de Date",err instanceof Error&&!(err instanceof RangeError)&&/ceas/i.test(err.message),String(err));
t=2000; const st=d2.stare();
check("ceas NaN: repetari nemutate (1)",st.repetări===1,JSON.stringify(st));
check("dupa ceas valid observarea merge",d2.observă({unealtă:"y"}).repetări===2);
// 9 luniReferinta nu e luni (2026-12-22 = marti; 2026-12-21 = luni)
const rau=parseazaTure("Luni 06:00-14:00",{luniReferintaISO:"2026-12-22"});
check("referinta marti: ambiguu, 0 ture, intrebare",rau.ambiguu===true&&rau.ture.length===0&&rau.intrebari.length>0,JSON.stringify(rau));
const bun=parseazaTure("Luni 06:00-14:00",{luniReferintaISO:"2026-12-21"});
check("referinta luni: o tura 2026-12-21",bun.ture.length===1&&bun.ture[0].dataISO==="2026-12-21",JSON.stringify(bun));
console.log(`pi17-detector-shift: ${n}/${n}`);
