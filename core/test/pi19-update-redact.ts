#!/usr/bin/env bun
import { mkdtempSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { UpdateStore } from "../src/update.ts";
import { scaneazaText } from "../src/redaction-shield.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean,d="")=>{if(c){passed++;console.log(`  ✓ ${n}`)}else{failed++;console.log(`  ✗ ${n} ${d}`)}};
// 5 writeManifest validează înainte de scriere
{
  const dir=mkdtempSync(join(tmpdir(),"pi19-upd-"));
  const store=new UpdateStore(dir);
  const bad:any={version:"0.22.0",versionCode:22,file:"hades.apk",sha256:"a".repeat(64),size:10,changelog:"x",published_at:"nu-e-dată"};
  let err:any=null; try{store.writeManifest(bad);}catch(e){err=e}
  check("5 published_at invalid = refuz la scriere",err!==null,String(err));
  check("5 manifestul nu a fost scris",!existsSync(join(dir,"manifest.json")));
  check("5 published() rămâne null",store.published()===null);
  const good={...bad,published_at:new Date().toISOString()};
  store.writeManifest(good);
  check("5 manifest valid scris+citit",store.published()?.versionCode===22);
}
// 6 numeCunoscute NFD/NFC
{
  const nfc="Ștefan a scris mesajul";
  const r1=scaneazaText(nfc,{numeCunoscute:["S\u0326tefan"]});
  check("6 nume NFD prinde text NFC",r1.constatari.some(c=>c.tip==="nume"),JSON.stringify(r1.constatari));
  check("6 text mascat fără nume",!!r1.textMascat&&!r1.textMascat.includes("tefan"),String(r1.textMascat));
  const nfd="S\u0326tefan a scris mesajul";
  const r2=scaneazaText(nfd,{numeCunoscute:["Ștefan"]});
  check("6 nume NFC prinde text NFD",r2.constatari.some(c=>c.tip==="nume"),JSON.stringify(r2.constatari));
  check("6 mascat NFD fără rest",!!r2.textMascat&&!r2.textMascat.includes("tefan"),String(r2.textMascat));
}
console.log(`pi19-update-redact: ${passed} passed, ${failed} failed`);
process.exit(failed?1:0);
