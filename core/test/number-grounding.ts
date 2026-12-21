import { leagăCifre, extrageCifre, parseazăNumăr } from "../src/number-grounding.ts";
let trecute = 0, total = 0;
const verifică = (nume: string, cond: boolean) => { total++; if (cond) trecute++; else console.error(`✗ ${nume}`); };
const aruncă = (nume: string, fn: () => unknown) => { try { fn(); verifică(nume, false); } catch { verifică(nume, true); } };

verifică("parsează 1.234,56", parseazăNumăr("1.234,56") === 1234.56);
verifică("parsează 1,5", parseazăNumăr("1,5") === 1.5);
verifică("parsează 1.234 (mii)", parseazăNumăr("1.234") === 1234);
verifică("extrage cu unitate", extrageCifre("a durat 250 ms și 2 GB")[0].unitate === "ms");
verifică("nu prinde cifre din identificatori (v0, sha256)", extrageCifre("versiunea v0.23, hash sha256").length === 0);
verifică("procent", extrageCifre("91,1% trecute")[0].unitate === "%");

const rezultat = leagăCifre(
  "Au trecut 833 teste din 833, în 250 ms; scor 0,911 și 42 de lucruri inventate.",
  [
    { id: "bun-test", fel: "unealtă", etichetă: "ieșire bun test", text: "833 pass, 0 fail, 250 ms" },
    { id: "memorie", fel: "memorie", etichetă: "MEMORY.md", text: "benchmark 0,911 pass" },
  ],
);
verifică("total cifre", rezultat.total === 5);
verifică("833 verificat din unealtă", rezultat.cifre[0].verificat && rezultat.cifre[0].surse.includes("bun-test"));
verifică("250 ms verificat cu unitate", rezultat.cifre[2].verificat && rezultat.cifre[2].unitate === "ms");
verifică("0,911 verificat din memorie", rezultat.cifre[3].verificat && rezultat.cifre[3].etichetă.includes("memorie"));
verifică("42 neverificat, fără sursă inventată", !rezultat.cifre[4].verificat && rezultat.cifre[4].surse.length === 0 && rezultat.cifre[4].etichetă === "neverificat");
verifică("sumar", rezultat.verificate === 4 && rezultat.neverificate === 1);

// Unitate nepotrivită: 250 GB nu e verificat de „250 ms”
const nepotrivit = leagăCifre("sunt 250 GB", [{ id: "s", fel: "fișier", etichetă: "log", text: "250 ms" }]);
verifică("unitate nepotrivită = neverificat", nepotrivit.cifre[0].verificat === false);

// Calcul ca sursă cu valori explicite
const calcul = leagăCifre("total 15 lei", [{ id: "calc", fel: "calcul", etichetă: "10+5", valori: [15] }]);
verifică("valoare de calcul verifică", calcul.cifre[0].verificat === true);

// Fără surse: totul neverificat, nimic inventat
const fără = leagăCifre("sunt 7 lucruri", []);
verifică("fără surse = neverificat", fără.neverificate === 1 && fără.cifre[0].surse.length === 0);
verifică("text fără cifre", leagăCifre("nimic numeric aici", []).etichetă === "nicio cifră în text");

aruncă("sursă fără text/valori refuzată", () => leagăCifre("1", [{ id: "x", fel: "fișier", etichetă: "y" }]));
aruncă("fel de sursă necunoscut refuzat", () => leagăCifre("1", [{ id: "x", fel: "ghicit" as never, etichetă: "y", text: "1" }]));

console.log(`number-grounding: ${trecute}/${total}`);
if (trecute !== total) process.exit(1);
