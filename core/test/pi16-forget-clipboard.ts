import assert from "./assert-shim.ts";
import { verificaStergere } from "../src/forget-proof.ts";
import { creeazaPunteClipboard } from "../src/clipboard-bridge.ts";
let n = 0; const check = (name: string, cond: boolean, extra = "") => { n++; assert.ok(cond, `${name} ${extra}`); console.log(`ok ${n} - ${name}`); };

// 7 forget acum invalid
let chemari = 0;
const probe = { vault: () => { chemari++; return false; }, index: () => { chemari++; return false; }, snapshot: () => { chemari++; return false; }, cache: () => { chemari++; return false; } };
for (const acum of [NaN, Infinity, -1]) {
  chemari = 0;
  const r = await verificaStergere({ termen: "secret", probe, acum });
  check(`forget acum=${acum}: verde false, ne-verificat, probe nechemate`, r.verde === false && r.stare === "ne-verificat" && chemari === 0, JSON.stringify(r) + ` chemari=${chemari}`);
}
const ok = await verificaStergere({ termen: "secret", probe, acum: 1000 });
check("forget acum valid verde", ok.verde === true && ok.verificatLa === 1000);

// 8 clipboard acum invalid
const p = creeazaPunteClipboard();
for (const acum of [NaN, Infinity, -5]) {
  const r = p.creeazaCard("text", acum);
  check(`clipboard acum=${acum}: refuz timp-invalid`, r.ok === false && r.motiv === "timp-invalid", JSON.stringify(r));
}
check("nimic stocat dupa refuzuri", p.numarCarduriActive(1000) === 0);
const c = p.creeazaCard("text", 1000);
check("card valid creat + expira", c.ok === true && p.citeste(c.card!.id, 1000 + 60000).ok === false);
console.log(`pi16-forget-clipboard: ${n}/${n}`);
