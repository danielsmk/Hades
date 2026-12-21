#!/usr/bin/env bun
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FeaturesStore } from "../src/features.ts";
import { CutieNeagraCrash } from "../src/crash-blackbox.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean,d="")=>{if(c){passed++;console.log(`  ✓ ${n}`)}else{failed++;console.log(`  ✗ ${n} ${d}`)}};
// 10 features: next_run_at corupt + enabled = due (fail-visible); at invalid = nimic
{
  const dir=mkdtempSync(join(tmpdir(),"pi21-"));
  const job=(id:string,enabled:boolean,next:string)=>({id,title:id,mission_text:"m",interval_minutes:60,enabled,created_at:"2026-01-01T00:00:00.000Z",last_run_at:null,next_run_at:next,runs:0});
  writeFileSync(join(dir,"features.json"),JSON.stringify({
    conversations:[{id:"c1",title:"P",created_at:"2026-01-01T00:00:00.000Z",updated_at:"2026-01-01T00:00:00.000Z",messages:[]}],
    active_id:"c1",goals:[],feed:[],
    jobs:[job("corupt",true,"nu-e-data"),job("corupt-off",false,"nu-e-data"),
          job("enabled-string","false" as any,"nu-e-data"),job("trecut",true,"2020-01-01T00:00:00.000Z"),job("viitor",true,"2999-01-01T00:00:00.000Z")],
  }));
  const s=new FeaturesStore(dir);
  const due=s.dueJobs(Date.parse("2026-06-01T00:00:00.000Z")).map(j=>j.id).sort();
  check("10 corupt enabled due, disabled/viitor nu",due.join(",")==="corupt,trecut",due.join(","));
  check("10 at NaN = nimic due",s.dueJobs(NaN).length===0);
  check("10 at Infinity = nimic due",s.dueJobs(Infinity).length===0);
}
// 12 crash: detalii non-obiect = raport invalid; absent/obiect ok
{
  const cutie=new CutieNeagraCrash();
  const baza={eticheta:"x",generatLaMs:0,necesitaConsimtamant:true};
  for(const d of ["secret123",42,null,["a"]] as any[]){
    const r=cutie.pregatesteTrimitere({...baza,evenimente:[{tip:"a",laMs:0,detalii:d}]} as any,true);
    check(`12 detalii ${JSON.stringify(d)} invalid`,r.pregatit===false&&/detaliile/.test((r as any).motiv??""),JSON.stringify(r));
  }
  const ok=cutie.pregatesteTrimitere({...baza,evenimente:[{tip:"a",laMs:0,detalii:{k:"v"}},{tip:"b",laMs:1}]} as any,true);
  check("12 detalii obiect/absent pregatit",ok.pregatit===true,JSON.stringify(ok));
}
console.log(`pi21-features-crash: ${passed} passed, ${failed} failed`);
process.exit(failed?1:0);
