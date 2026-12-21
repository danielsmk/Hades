import { probaDinTexte } from "../src/forget-proof.ts";
import { stareInitiala, porneste, primeste, opreste } from "../src/driving-mode.ts";
import { verifica, egal, raport } from "./harness.ts";

// 9. forget-proof: diacritice vechi/noi si fara diacritice = prezent (nu verde fals)
verifica(probaDinTexte(["copie şecret veche"])("șecret") === true, "ş vechi vs ș nou = prezent");
verifica(probaDinTexte(["ȘTEFAN a scris"])("stefan") === true, "fara diacritice gaseste cu diacritice");
verifica(probaDinTexte(["alt text"])("șecret") === false, "absent ramane absent");
verifica(probaDinTexte(["Secret-Vechi"])("secret-vechi") === true, "case-insensitive pastrat");

// 10. driving: opreste timp invalid nu minte rezumatul (parcatele reale)
let s = porneste(stareInitiala(), 1000).stare;
s = primeste(s, { id: "1", titlu: "Unu", urgenta: "mare", marime: "mica", detaliu: "d" }, 1100).stare;
s = primeste(s, { id: "2", titlu: "Doi", urgenta: "mica", marime: "mare", detaliu: "d" }, 1200).stare;
const refuz = opreste(s, NaN);
egal(refuz.stare.activ, true, "timp invalid: ramane activ");
egal(refuz.rezumat.totalParcate, 2, "rezumat refuz spune totalParcate real 2");
egal(refuz.rezumat.titluri.length, 2, "titluri reale in rezumatul de refuz");
const oprit = opreste(refuz.stare, 2000);
egal(oprit.stare.activ, false, "oprire valida dupa refuz");
egal(oprit.rezumat.totalParcate, 2, "totalParcate 2 la oprire valida");
raport("pi14-forget-driving");
