import { RegistruSesiuni } from "../src/concurrent-sessions.ts";
import { FeaturesStore } from "../src/features.ts";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
let passed=0, failed=0;
const check=(n:string,c:boolean)=>{ if(c){passed++;console.log("  ok",n);}else{failed++;console.log("  FAIL",n);} };
// concurrent: validare esuata NU avanseaza ceasul
{
  const r=new RegistruSesiuni();
  const bad=r.deschide("s","",5000,1000);
  check("owner gol respins", !bad.ok);
  const good=r.deschide("s","o",4000,1000);
  check("ceas neavansat de validare esuata", good.ok===true);
  const r2=new RegistruSesiuni();
  r2.deschide("s","o",NaN,1000);
  check("NaN respins, ceas curat", r2.deschide("s","o",100,1000).ok===true);
  const r3=new RegistruSesiuni();
  const badTtl=r3.deschide("s","o",5000,-1);
  check("ttl invalid respins+ceas curat", !badTtl.ok && r3.deschide("s","o",4000,1000).ok===true);
}
// features: JSON cu tipuri gresite / active_id invalid
{
  const dir=mkdtempSync(join(tmpdir(),"pi15-"));
  writeFileSync(join(dir,"features.json"), JSON.stringify({
    conversations:[{id:"a",title:"A",created_at:"x",updated_at:"x",messages:[]},
                   {id:123,title:"bad"}, "junk", null],
    active_id:"inexistent", goals:{}, jobs:"x", feed:null}));
  const s=new FeaturesStore(dir);
  check("conversatii invalide filtrate", s.conversations().conversations.length===1);
  check("active_id invalid -> prima", s.activeId()==="a");
  check("conversation necunoscuta -> prima, nu null", s.conversation("zzz")?.id==="a");
  s.appendMessage("zzz","lord","salut",null);
  check("append nu pierde mesajul", s.conversation("a")!.messages.length===1);
  check("goals/jobs/feed ne-array -> []", Array.isArray(s.goals()) && s.goals().length===0);
}
{
  const dir=mkdtempSync(join(tmpdir(),"pi15-"));
  writeFileSync(join(dir,"features.json"), JSON.stringify({conversations:{},active_id:5}));
  const s=new FeaturesStore(dir);
  check("conversations obiect -> conversatie principala creata", s.conversations().conversations.length===1 && s.activeId()!==null);
}
console.log(`pi15-concurrent-features: ${passed}/${passed+failed}`);
if(failed) process.exit(1);
