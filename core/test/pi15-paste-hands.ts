import { alegeOptiune, scaneazaLipire } from "../src/paste-guard.ts";
import { hashInventar } from "../src/hands-rehearsal.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean)=>{ if(c){passed++;console.log("  ok",n);}else{failed++;console.log("  FAIL",n);} };
// paste: rezultat forjat cu optiune necunoscuta in optiuni -> respins, nu undefined
{
  const curat=scaneazaLipire("text curat");
  const forjat={...curat, optiuni:["x-necunoscut"] as any};
  const d=alegeOptiune(forjat, "x-necunoscut" as any);
  check("optiune necunoscuta respinsa fail-closed", !!d && d.permis===false && d.actiune==="respins" && d.textDeTrimis===null);
  const d2=alegeOptiune(curat, "trimite-original");
  check("optiune legitima neatinsa", d2.permis===true);
}
// hands: hash independent de ordine inclusiv duplicate id cu etichete diferite
{
  const a={id:"a",eticheta:"A"}, b={id:"a",eticheta:"B"};
  check("duplicate id: [a,b]==[b,a]", hashInventar({elemente:[a,b]})===hashInventar({elemente:[b,a]}));
  check("[a,a]!=[a]", hashInventar({elemente:[a,a]})!==hashInventar({elemente:[a]}));
  const c={id:"c",eticheta:"C",x:1}, d={id:"c",eticheta:"C",x:2};
  check("duplicate id x diferit: ordine irelevanta", hashInventar({elemente:[c,d]})===hashInventar({elemente:[d,c]}));
}
console.log(`pi15-paste-hands: ${passed}/${passed+failed}`);
if(failed) process.exit(1);
