#!/usr/bin/env bun
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DeviceStore, tokenFromRequest } from "../src/auth.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean,d="")=>{if(c){passed++;console.log(`  ✓ ${n}`)}else{failed++;console.log(`  ✗ ${n} ${d}`)}};
// 1 intrari invalide in devices.json sarite, validul ramane
{
  const dir=mkdtempSync(join(tmpdir(),"pi23-auth-"));
  const s1=new DeviceStore(dir);
  const d=s1.createDevice("bun","local",["read"]);
  const file=JSON.parse(readFileSync(join(dir,"devices.json"),"utf8"));
  const devs=file.devices??file;
  devs.push({id:null,scope:"local",perms:["read"],token_hash:null});
  devs.push({id:"x1",scope:"orbit",perms:["read"],token_hash:"abc"});
  devs.push({id:"",scope:"local",perms:["read"],token_hash:"def"});
  devs.push(null);
  devs.push("gunoi");
  writeFileSync(join(dir,"devices.json"),JSON.stringify(file));
  let s2:any=null, threw=false;
  try{ s2=new DeviceStore(dir); }catch{ threw=true; }
  check("1 load nu arunca pe intrari invalide",!threw);
  let auth:any=null; threw=false;
  try{ auth=s2?.authenticate(d.token); }catch{ threw=true; }
  check("1 authenticate valid merge, nu arunca",!threw&&auth?.id===d.device_id,JSON.stringify(auth));
  check("1 doar device-ul valid in lista",s2?.list().length===1,JSON.stringify(s2?.list()));
  let bad:any="x"; threw=false;
  try{ bad=s2?.authenticate("hades_inexistent"); }catch{ threw=true; }
  check("1 authenticate necunoscut null fara throw",!threw&&bad===null);
}
// 2 cookie percent invalid -> null
{
  const req=new Request("http://x/",{headers:{cookie:"hades_session=%E0%A4%A"}});
  let v:any="x", threw=false;
  try{ v=tokenFromRequest(req); }catch{ threw=true; }
  check("2 cookie invalid -> null, nu URIError",!threw&&v===null,String(v));
  const ok=new Request("http://x/",{headers:{cookie:"hades_session=a%20b"}});
  check("2 cookie valid percent decodeaza",tokenFromRequest(ok)==="a b");
  const zz=new Request("http://x/",{headers:{cookie:"hades_session=%ZZ"}});
  let v2:any="x"; threw=false;
  try{ v2=tokenFromRequest(zz); }catch{ threw=true; }
  check("2 cookie %ZZ -> null",!threw&&v2===null,String(v2));
}
console.log(`pi23-auth: ${passed} passed, ${failed} failed`);
process.exit(failed?1:0);
