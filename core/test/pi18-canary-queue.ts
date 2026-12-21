import assert from "./assert-shim.ts";
let n=0; const check=(name:string,cond:boolean,extra="")=>{n++;assert.ok(cond,`${name} ${extra}`);console.log(`ok ${n} - ${name}`);};

import { ingheataSuita, comparaCanar } from "../src/canary.ts";
import { creeazaCoada, adaugaDecizie, cardActiv } from "../src/decision-queue.ts";
const suita=ingheataSuita("s","1",[{id:"a",titlu:"A",greutate:1e308},{id:"b",titlu:"B",greutate:1e308}],0);
const rez=[{id:"a",trecut:true},{id:"b",trecut:true}];
const v=comparaCanar(suita,rez,rez,1000);
check("greutate overflow promovare blocata", v.promovare==="blocată", JSON.stringify(v.motive));
check("motiv numeste greutatea/suita", v.motive.some(m=>/greutate|suit/i.test(m)), v.motive.join(";"));
const suita2=ingheataSuita("s","1",[{id:"a",titlu:"A",greutate:2},{id:"b",titlu:"B",greutate:1}],0);
check("greutati normale permisa", comparaCanar(suita2,rez,rez,1000).promovare==="permisă");
const r=adaugaDecizie(creeazaCoada(),{id:"d1",titlu:"D",misiuniDeblocate:1,creatLaMs:0,amanataPanaLaMs:NaN} as any);
check("amanataPanaLaMs NaN respinsa", r.ok===false, JSON.stringify(r));
const r2=adaugaDecizie(creeazaCoada(),{id:"d1",titlu:"D",misiuniDeblocate:1,creatLaMs:0,amanataPanaLaMs:5000} as any);
check("amanataPanaLaMs finit ok", r2.ok===true);
check("card activ dupa amanare", r2.ok && cardActiv(r2.coada,6000)?.id==="d1");
console.log(`pi18-canary-queue: ${n}/${n}`);
