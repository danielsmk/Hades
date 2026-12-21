import assert from "./assert-shim.ts";
let n=0; const check=(name:string,cond:boolean,extra="")=>{n++;assert.ok(cond,`${name} ${extra}`);console.log(`ok ${n} - ${name}`);};

import { TriggerEngine } from "../src/triggers.ts";
import { creeazaPunteClipboard } from "../src/clipboard-bridge.ts";
let mesaj="";
try{ TriggerEngine.restore([], {} as any);}catch(e:any){mesaj=e.message;}
check("restore {} eroare numita", /stare invalida/i.test(mesaj), mesaj);
mesaj="";
try{ TriggerEngine.restore([], null as any);}catch(e:any){mesaj=e.message;}
check("restore null eroare numita", /stare invalida/i.test(mesaj), mesaj);
const eng=new TriggerEngine([]);
const rest=TriggerEngine.restore([], eng.serialize());
check("restore valid ok", rest instanceof TriggerEngine);
const punte=creeazaPunteClipboard();
let aruncat=false; let r:any;
try{ r=punte.creeazaCard(null as any,1000);}catch{aruncat=true;}
check("creeazaCard null fara throw", !aruncat);
check("creeazaCard null ok false", r?.ok===false);
check("creeazaCard valid ok", punte.creeazaCard("salut",1000).ok===true);
console.log(`pi18-triggers-clip: ${n}/${n}`);
