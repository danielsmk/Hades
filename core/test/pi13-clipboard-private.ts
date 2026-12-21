import { scaneazaSecrete } from "../src/clipboard-bridge.ts";
import { activeaza } from "../src/private-mode.ts";
import { verifica, egal, raport } from "./harness.ts";

// 7. Card doar cu Luhn valid; cifre lungi non-card rămân nemascate
let s = scaneazaSecrete("id 1234567890123 final");
verifica(s.textMascat.includes("1234567890123"), "13 cifre Luhn-invalid nemascate");
verifica(!s.tipuri.includes("card-bancar"), "tipul card-bancar absent la Luhn invalid");
s = scaneazaSecrete("card 4242424242424242 final");
verifica(!s.textMascat.includes("4242424242424242"), "card Luhn-valid mascat");
verifica(s.tipuri.includes("card-bancar"), "tipul card-bancar prezent la Luhn valid");

// 8. Stare coruptă activ+expiraLaMs null: re-activarea refuzată, contoare păstrate
const stare = { activ: true, inceputLaMs: 1000, expiraLaMs: null,
  numaratori: { capturiBlocate: 3, propuneriBlocate: 2, jurnaleBlocate: 1 } };
const rez = activeaza(stare, 5000);
egal(rez.activat, false, "activ+null nu se re-activează (fără reset)");
egal(rez.stare.numaratori.capturiBlocate, 3, "contoarele păstrate");
raport("pi13-clipboard-private");
