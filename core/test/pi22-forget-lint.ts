#!/usr/bin/env bun
import { probaDinTexte } from "../src/forget-proof.ts";
import { analizeazaComanda } from "../src/command-lint.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean,d="")=>{if(c){passed++;console.log(`  ✓ ${n}`)}else{failed++;console.log(`  ✗ ${n} ${d}`)}};
check("8 lista goala ne-verificat true", probaDinTexte([])("secret")===true);
check("8 non-array ne-verificat true", probaDinTexte(null as any)("secret")===true);
check("8 termen doar diacritic true", probaDinTexte(["text curat"])("́")===true);
check("8 absent real false", probaDinTexte(["text curat"])("secret")===false);
check("8 prezent real true", probaDinTexte(["aici e secret"])("secret")===true);
check("9 ls; ruby nu e scazut", analizeazaComanda("ls; ruby -e 'x=1'").riscMaxim!=="scăzut", analizeazaComanda("ls; ruby -e 'x=1'").riscMaxim);
check("9 ls;ls scazut", analizeazaComanda("ls; ls -la").riscMaxim==="scăzut", analizeazaComanda("ls; ls -la").riscMaxim);
check("9 echo && necunoscuta mediu+", analizeazaComanda("echo ok && comanda-necunoscuta-xyz --go").riscMaxim!=="scăzut");
check("9 echo || necunoscuta mediu+", analizeazaComanda("cat fisier || altceva-necunoscut").riscMaxim!=="scăzut");
check("9 punct-virgula in ghilimele scazut", analizeazaComanda('echo "a;b"').riscMaxim==="scăzut", analizeazaComanda('echo "a;b"').riscMaxim);
check("9 ls && cat scazut", analizeazaComanda("ls && cat fisier.txt").riscMaxim==="scăzut", analizeazaComanda("ls && cat fisier.txt").riscMaxim);
console.log(`pi22-forget-lint: ${passed} passed, ${failed} failed`);
process.exit(failed?1:0);
