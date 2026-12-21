#!/usr/bin/env bun
import { mkdtempSync, mkdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MeowCore } from "../src/core.ts";
import { startServer } from "../src/server.ts";
import {
  CALENDAR_READONLY_SCOPE, CalendarReadonlyConnector, ConnectorError,
} from "../src/connector-calendar.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean,d="")=>{if(c){passed++;console.log(`  ✓ ${n}`)}else{failed++;console.log(`  ✗ ${n} ${d}`)}};
// 1 revoke alt device cere admin; self-revoke permis
{
  const dir=mkdtempSync(join(tmpdir(),"pi20-srv-")); const sb=join(dir,"sandbox"); mkdirSync(sb,{recursive:true});
  const core=new MeowCore({dataDir:dir,sandboxDir:sb,modelBaseUrl:"http://127.0.0.1:9/v1",model:"heretic-9b",forceMock:true,approvalTimeoutMs:60000});
  const owner:any=core.devices.pair(readFileSync(join(dir,"pairing-code.txt"),"utf8").trim(),"owner");
  const code2=core.devices.regeneratePairingCode("local",["read"]);
  const reader:any=core.devices.pair(code2,"reader");
  check("1 setup owner+reader",owner.ok&&reader.ok,JSON.stringify({owner,reader}));
  const server=startServer(core,"127.0.0.1",0); const base=`http://127.0.0.1:${server.port}`;
  const post=async(token:string,body:unknown)=>{
    const r=await fetch(`${base}/devices/revoke`,{method:"POST",headers:{"x-hades-token":token,"content-type":"application/json"},body:JSON.stringify(body)});
    return {http:r.status,body:await r.json() as any};
  };
  const bad=await post(reader.token,{device_id:owner.device_id});
  check("1 read-only local NU revoca owner (403)",bad.http===403,JSON.stringify(bad));
  const alive=await fetch(`${base}/devices`,{headers:{"x-hades-token":owner.token}});
  check("1 owner ramane activ dupa incercare",alive.status===200,String(alive.status));
  const self=await post(reader.token,{device_id:reader.device_id});
  check("1 self-revoke permis (200)",self.http===200,JSON.stringify(self));
  server.stop(true); core.close();
}
// 2 allow_cloud downgrade in timpul refresh = refuz, 0 provider
{
  let now=Date.parse("2026-12-20T12:00:00Z");
  let providerCalls=0; let release!:()=>void;
  const gate=new Promise<void>((r)=>{release=r});
  let refreshStarted=false;
  const conn=new CalendarReadonlyConnector({
    client_id:"fixture",
    provider:{async listEvents(){providerCalls++;return {items:[]}}},
    exchanger:{
      async exchangeCode(){return {access_token:"A1",refresh_token:"R1",expires_in:60,scope:CALENDAR_READONLY_SCOPE,token_type:"Bearer"}},
      async refresh(){refreshStarted=true;await gate;return {access_token:"A2",refresh_token:"R2",expires_in:3600,scope:CALENDAR_READONLY_SCOPE,token_type:"Bearer"}},
    },
    now:()=>now,
  });
  const cloud={device_id:"dev-cloud",scope:"cloud" as const};
  const grantWith=async(allow:boolean)=>{
    const {url}=conn.beginAuthorization(cloud,"http://127.0.0.1:8917/oauth/callback",{allow_cloud:allow});
    const state=new URL(url).searchParams.get("state")!;
    return conn.handleCallback(cloud,{code:"CODE",state});
  };
  await grantWith(true);
  now+=120_000; // token expirat -> refresh
  const pending=conn.invokeTool(cloud,"calendar_list_events",{time_min:"2026-12-21T00:00:00Z",time_max:"2026-12-22T00:00:00Z"});
  for(let i=0;i<50&&!refreshStarted;i++) await new Promise((r)=>setTimeout(r,10));
  check("2 refresh pornit",refreshStarted);
  await grantWith(false); // downgrade allow_cloud in timpul await
  release();
  let err:any=null; try{await pending}catch(e){err=e}
  check("2 downgrade in refresh = CLOUD_NOT_ALLOWED",err instanceof ConnectorError&&err.code==="CLOUD_NOT_ALLOWED",String(err));
  check("2 zero apeluri provider",providerCalls===0,String(providerCalls));
}
console.log(`pi20-server-connector: ${passed} passed, ${failed} failed`);
process.exit(failed?1:0);
