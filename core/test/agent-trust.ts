import assert from "./assert-shim.ts";
import { creeazaLedger, inregistreaza, sumarAgent, sugereazaAgent } from "../src/agent-trust.ts";
import type { EvenimentAgent, LedgerAgenti, RezultatEveniment } from "../src/agent-trust.ts";

let n = 0;
const ok = (cond: unknown, mesaj: string) => { assert.ok(cond, mesaj); n++; };
const egal = (a: unknown, b: unknown, mesaj: string) => { assert.equal(a, b, mesaj); n++; };

let ceas = 1_767_225_600_000;
const ev = (agent: string, rezultat: RezultatEveniment, tipSarcina = "patch-ui"): EvenimentAgent =>
  ({ agent, tipSarcina, rezultat, la: ceas += 1000 });
const adauga = (l: LedgerAgenti, agent: string, rezultat: RezultatEveniment, deCate: number, tip?: string) => {
  for (let i = 0; i < deCate; i++) l = inregistreaza(l, ev(agent, rezultat, tip));
  return l;
};

let ledger = creeazaLedger();
egal(ledger.evenimente.length, 0, "ledger gol la start");
const gol = sugereazaAgent(ledger, "patch-ui");
egal(gol.sugestie, null, "fără istoric = fără sugestie");
egal(gol.delegareAutomata, false, "niciodată delegare automată");

// Bo: istoric solid. Devil: istoric mic, perfect dar mic.
ledger = adauga(ledger, "Bo", "patch-trimis", 8);
ledger = adauga(ledger, "Bo", "gate-trecut", 7);
ledger = adauga(ledger, "Bo", "teste-trecute", 7);
ledger = adauga(ledger, "Bo", "aprobat", 6);
ledger = adauga(ledger, "Bo", "respins", 2);
ledger = adauga(ledger, "Bo", "regresie", 1);
ledger = adauga(ledger, "Devil", "aprobat", 2);

const sumarBo = sumarAgent(ledger, "Bo", "patch-ui");
egal(sumarBo.patchuri, 8, "patch-uri numărate");
egal(sumarBo.aprobate, 6, "aprobate numărate");
egal(sumarBo.respinse, 2, "respinse numărate");
egal(sumarBo.regresii, 1, "regresii numărate");
egal(sumarBo.rataAprobare, 0.75, "rată aprobare 6/8");
egal(sumarBo.esantionMic, false, "8 decizii = eșantion suficient");
egal(sumarBo.scor, 7 + 7 + 12 - 2 - 3, "scor transparent");

const sumarDevil = sumarAgent(ledger, "Devil", "patch-ui");
egal(sumarDevil.esantionMic, true, "2 decizii = eșantion mic marcat");
egal(sumarDevil.rataAprobare, 1, "rată perfectă, dar pe eșantion mic");

const sugestie = sugereazaAgent(ledger, "patch-ui");
egal(sugestie.sugestie, "Bo", "sugestia urmează numerele");
egal(sugestie.delegareAutomata, false, "sugestie, nu delegare");
ok(sugestie.clasament.length === 2, "clasament cu ambii agenți");
ok(sugestie.motiv.includes("6 aprobate"), "motivul arată numerele");

// Doar eșantion mic pe alt tip de sarcină → fără sugestie fermă.
let mic = creeazaLedger();
mic = adauga(mic, "How", "aprobat", 3, "skill");
const sugestieMica = sugereazaAgent(mic, "skill");
egal(sugestieMica.sugestie, null, "eșantion mic = fără sugestie fermă");
egal(sugestieMica.incredere, "scăzută (eșantion mic)", "încredere marcată scăzută");
ok(sugestieMica.clasament[0].esantionMic, "liderul marcat eșantion mic în clasament");

// Egalitate exactă cu eșantion suficient → alege omul.
let egalLedger = creeazaLedger();
egalLedger = adauga(egalLedger, "A", "aprobat", 5, "audit");
egalLedger = adauga(egalLedger, "B", "aprobat", 5, "audit");
const egalitate = sugereazaAgent(egalLedger, "audit");
egal(egalitate.sugestie, null, "egalitate = fără sugestie");

// Tipul de sarcină contează: Bo pe patch-ui nu contează la audit.
egal(sumarAgent(ledger, "Bo", "audit").esantion, 0, "istoricul e per tip de sarcină");
egal(sumarAgent(ledger, "Bo", "audit").rataAprobare, null, "fără decizii = rată null");

// Imutabilitate + validare fail-closed.
const inainte = ledger.evenimente.length;
const nou = inregistreaza(ledger, ev("Bo", "aprobat"));
egal(ledger.evenimente.length, inainte, "ledgerul vechi neatins");
egal(nou.evenimente.length, inainte + 1, "ledgerul nou are evenimentul");
assert.throws(() => inregistreaza(ledger, ev("", "aprobat")), /fără agent/); n++;
assert.throws(
  () => inregistreaza(ledger, { agent: "Bo", tipSarcina: "x", rezultat: "aprobat", la: NaN }),
  /timp injectat/,
); n++;

console.log(`OK agent-trust: ${n} verificări`);
