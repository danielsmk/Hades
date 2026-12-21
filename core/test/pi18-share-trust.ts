import assert from "./assert-shim.ts";
let n=0; const check=(name:string,cond:boolean,extra="")=>{n++;assert.ok(cond,`${name} ${extra}`);console.log(`ok ${n} - ${name}`);};

import { primeste, stareInitiala } from "../src/share-intake.ts";
import { creeazaLedger, inregistreaza, sugereazaAgent } from "../src/agent-trust.ts";
let aruncat=false; let r:any;
try{ r=primeste(stareInitiala(), undefined as any, 1000);}catch{aruncat=true;}
check("primeste undefined fara throw", !aruncat);
check("primeste undefined refuzat", r?.acceptat===false && typeof r?.motiv==="string" && r.motiv.length>0);
let r2:any; aruncat=false;
try{ r2=primeste(stareInitiala(), null as any, 1000);}catch{aruncat=true;}
check("primeste null refuzat fara throw", !aruncat && r2?.acceptat===false);
const ok=primeste(stareInitiala(),{pachetSursa:"com.whatsapp",text:"salut"},1000);
check("primeste valid ok", ok.acceptat===true);
let ledger=creeazaLedger();
ledger=inregistreaza(ledger,{agent:"a",tipSarcina:"t",rezultat:"patch-trimis",la:1} as any);
const s=sugereazaAgent(ledger,"t",{esantionMinim:NaN});
check("esantionMinim NaN fara sugestie", s.sugestie===null, JSON.stringify(s.sugestie));
const s2=sugereazaAgent(ledger,"t",{esantionMinim:0});
check("esantionMinim 0 fara sugestie pe 0 decizii", s2.sugestie===null, JSON.stringify(s2.sugestie));
console.log(`pi18-share-trust: ${n}/${n}`);
