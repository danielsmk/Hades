#!/usr/bin/env bun
import { OperationLedger } from "../src/operations.ts";
import { parseEnvInt } from "../src/env-config.ts";
import { creeazăLedgerEgress } from "../src/egress-ledger.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean,d="")=>{if(c){passed++;console.log(`  ✓ ${n}`)}else{failed++;console.log(`  ✗ ${n} ${d}`)}};
// 8 operations restore valideaza campurile text
{
  const base={kind:"mission",state:"queued",payload_hash:"a".repeat(64),deliveries:1,
    created_at:"2026-12-21T00:00:00.000Z",updated_at:"2026-12-21T00:00:00.000Z"};
  const led=new OperationLedger();
  const skipped=led.restore([
    {...base,operation_id:"op-bun",ref_id:"ref-bun"},
    {...base,operation_id:"",ref_id:"ref-gol"},
    {...base,operation_id:"op2",ref_id:null},
    {...base,operation_id:"op3",ref_id:"ref3",created_at:123},
    {...base,operation_id:"op4",ref_id:"ref4",updated_at:"nu-e-data"},
    {...base,operation_id:42,ref_id:"ref5"},
  ]);
  check("8 validul restaurat",led.get("op-bun")!==null);
  check("8 invalidele sarite+numarate",skipped===5,String(skipped));
  check("8 ref null nu se potriveste",led.get("op2")===null&&led.get("op3")===null&&led.get("op4")===null);
}
// 9 parseEnvInt overflow -> fallback
{
  check("9 >MAX_SAFE_INTEGER fallback",parseEnvInt("9007199254740993",8192,1)===8192,String(parseEnvInt("9007199254740993",8192,1)));
  check("9 MAX_SAFE_INTEGER acceptat",parseEnvInt("9007199254740991",8192,1)===9007199254740991);
  check("9 normal neschimbat",parseEnvInt("42",8192,1)===42);
  check("9 1e20 fallback",parseEnvInt("1e20",8192,1)===8192,String(parseEnvInt("1e20",8192,1)));
}
// 10 egress curataExpirate ceas invalid arunca
{
  let t=Date.parse("2026-12-21T00:00:00.000Z");
  const led=creeazăLedgerEgress({acum:()=>t,ttlMs:1000});
  led.înregistrează({fel:"local",destinație:"pc",model:"m",categorii:["sistem"],payload:"x"});
  t=NaN;
  let threw=false;
  try{ led.curățăExpirate(); }catch(e){ threw=String(e).includes("Ceas invalid"); }
  check("10 ceas NaN arunca Ceas invalid",threw);
  check("10 chitanta ne-stearsa la ceas invalid",led.listă().length===1);
  t=Date.parse("2026-12-21T00:00:02.000Z");
  check("10 curatare normala merge",led.curățăExpirate()===1&&led.listă().length===0);
}
console.log(`pi23-ops-env-egress: ${passed} passed, ${failed} failed`);
process.exit(failed?1:0);
