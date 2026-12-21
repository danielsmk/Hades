
import assert from "./assert-shim.ts";
// @ts-ignore modul nou in patch
import { parseEnvInt } from "../src/env-config.ts";
let n=0; const check=(name:string,cond:boolean,extra="")=>{n++;assert.ok(cond,`${name} ${extra}`);console.log(`ok ${n} - ${name}`);};
check("valid",parseEnvInt("5000",120000,1)===5000);
check("abc => fallback",parseEnvInt("abc",120000,1)===120000);
check("undefined => fallback",parseEnvInt(undefined,120000,1)===120000);
check("gol/spatii => fallback",parseEnvInt("  ",120000,1)===120000);
check("negativ sub minim => fallback",parseEnvInt("-5",120000,1)===120000);
check("zero sub minim 1 => fallback",parseEnvInt("0",8192,1)===8192);
check("zero permis cu minim 0",parseEnvInt("0",30000,0)===0);
check("fractionar => floor intreg",parseEnvInt("12.9",100,1)===12);
check("Infinity text => fallback",parseEnvInt("Infinity",100,1)===100);
check("spatii in jur ok",parseEnvInt(" 42 ",100,1)===42);
console.log(`pi17-env: ${n}/${n}`);
