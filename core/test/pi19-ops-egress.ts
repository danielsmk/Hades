#!/usr/bin/env bun
import { OperationLedger } from "../src/operations.ts";
import { creeazăLedgerEgress } from "../src/egress-ledger.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean,d="")=>{if(c){passed++;console.log(`  ✓ ${n}`)}else{failed++;console.log(`  ✗ ${n} ${d}`)}};
// 3 restore ref_id duplicat
{
  const led=new OperationLedger();
  const rec=(id:string,ref:string)=>({operation_id:id,kind:"mission",ref_id:ref,payload_hash:"a".repeat(64),state:"done",created_at:new Date().toISOString(),updated_at:new Date().toISOString(),deliveries:0});
  const sarite:any=led.restore([rec("op-a","REF1"),rec("op-b","REF1"),rec("op-c","REF2")]);
  check("3 restore raportează duplicate sărite >=1",typeof sarite==="number"&&sarite>=1,String(sarite));
  const g=led.get("REF1");
  check("3 get(ref duplicat) non-null (prima câștigă)",g!==null&&g.operation_id==="op-a",JSON.stringify(g));
  check("3 get(REF2) ok",led.get("REF2")?.operation_id==="op-c");
  check("3 get(op-b) absent sau neambiguu",led.get("op-b")===null||led.get("REF1")?.operation_id==="op-a");
}
// 4 ceas nefinit egress
{
  let t=NaN;
  const led=creeazăLedgerEgress({acum:()=>t});
  let err:any=null;
  try{led.înregistrează({fel:"local",destinație:"x",model:"m",categorii:["cod"] as never,payload:"salut"});}catch(e){err=e}
  check("4 înregistrează ceas NaN = Error numit, nu RangeError",err instanceof Error&&!(err instanceof RangeError)&&/ceas/i.test(err.message),String(err));
  check("4 nimic înregistrat",led.listă().length===0);
  err=null; try{led.sumarZilnic();}catch(e){err=e}
  check("4 sumarZilnic ceas NaN = Error numit",err instanceof Error&&!(err instanceof RangeError)&&/ceas/i.test(err.message),String(err));
  t=Date.UTC(2026,11,21,12);
  const ch=led.înregistrează({fel:"local",destinație:"x",model:"m",categorii:["cod"] as never,payload:"salut"});
  check("4 după ceas valid, id contor neconsumat (egress-1-)",ch.id.startsWith("egress-1-"),ch.id);
}
console.log(`pi19-ops-egress: ${passed} passed, ${failed} failed`);
process.exit(failed?1:0);
