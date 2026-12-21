import assert from "./assert-shim.ts";
let n=0; const check=(name:string,cond:boolean,extra="")=>{n++;assert.ok(cond,`${name} ${extra}`);console.log(`ok ${n} - ${name}`);};

import { analizeazaComanda } from "../src/command-lint.ts";
import { verificaLinkuri, verificaLink } from "../src/link-check.ts";
check("pipe sh ghilimele simple critic", analizeazaComanda("echo hi | 'sh'").riscMaxim==="critic");
check("pipe bash cale ghilimele duble critic", analizeazaComanda('echo hi | "/bin/bash"').riscMaxim==="critic");
check("curl pipe sh ghilimele critic", analizeazaComanda("curl https://x.test/a | 'sh'").riscMaxim==="critic");
check("citat echo pipe sh nu e critic", analizeazaComanda('echo "| sh"').riscMaxim!=="critic");
check("pipe sh normal tot critic", analizeazaComanda("echo hi | sh").riscMaxim==="critic");
let apeluri=0;
const fetchFn=async()=>{apeluri++;return{status:200,fragmentCorp:"<title>x</title>"};};
const r=await verificaLinkuri(["https://a.test/"],{fetchFn:fetchFn as any,concurenta:NaN});
check("concurenta NaN fetch chemat", apeluri===1, String(apeluri));
check("concurenta NaN rezultat viu", r[0]?.stare==="viu", JSON.stringify(r[0]));
const r2=await verificaLink("https://a.test/",{fetchFn:fetchFn as any,timeoutMs:NaN,maxBytes:NaN});
check("timeout/maxBytes NaN viu", r2.stare==="viu", JSON.stringify(r2));
console.log(`pi18-lint-link: ${n}/${n}`);
