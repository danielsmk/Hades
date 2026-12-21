import { creeazaLedger, inregistreaza, sugereazaAgent } from "../src/agent-trust.ts";
import { dovedeșteScop } from "../src/scope-proof.ts";
import { verifica, egal, raport } from "./harness.ts";

// 9. Egalitate în frunte cu al doilea eșantion mic = tot null
let led = creeazaLedger();
for (let i = 0; i < 5; i++) led = inregistreaza(led, { agent: "A", tipSarcina: "patch", rezultat: "aprobat", la: i });
for (let i = 0; i < 2; i++) led = inregistreaza(led, { agent: "B", tipSarcina: "patch", rezultat: "aprobat", la: 10 + i });
// A scor 10 (5x2), B scor 4 -> ajustează: B mai primește gate-trecut x6 = +6 => scor 10, eșantion tot 2
for (let i = 0; i < 6; i++) led = inregistreaza(led, { agent: "B", tipSarcina: "patch", rezultat: "gate-trecut", la: 20 + i });
const sug = sugereazaAgent(led, "patch");
egal(sug.sugestie, null, "egalitate scor în frunte (al doilea mic) = null");

// 10. fel necunoscut respins și fără afirmații; evenimente non-array aruncă
const manifest = [{ cale: "a.ts", hash: "a".repeat(64) }];
let aruncat = false;
try {
  dovedeșteScop({ scopPermis: ["a.ts"], înainte: manifest, după: manifest,
    evenimente: [{ fel: "x" } as never] });
} catch { aruncat = true; }
verifica(aruncat, "fel necunoscut fără afirmații aruncă");
aruncat = false;
try {
  dovedeșteScop({ scopPermis: ["a.ts"], înainte: manifest, după: manifest,
    evenimente: {} as never, afirmații: { zeroMesaje: true } });
} catch { aruncat = true; }
verifica(aruncat, "evenimente non-array aruncă (nu TypeError ascuns / nu trece)");
raport("pi13-trust-scope");
