import { umanizeazăEroare } from "../src/error-humanizer.ts";
let trecute = 0, total = 0;
const verifică = (nume: string, cond: boolean) => { total++; if (cond) trecute++; else console.error(`✗ ${nume}`); };

const relay = umanizeazăEroare("Error: connect ECONNREFUSED 100.64.0.1:8788 (relay)");
verifică("relay jos recunoscut", relay.fel === "relay-jos" && relay.cunoscută);
verifică("relay: titlu simplu, fără jargon", !relay.titlu.includes("ECONNREFUSED") && !relay.explicație.includes("ECONNREFUSED"));
verifică("log păstrat separat", relay.log.includes("ECONNREFUSED"));
verifică("ce nu s-a pierdut + un pas", relay.ceNuSAaPierdut.length > 0 && relay.pasUrmător.length > 0);

const model = umanizeazăEroare({ mesaj: "model not loaded", status: 503 });
verifică("model neîncărcat recunoscut", model.fel === "model-neîncărcat");

const permisiune = umanizeazăEroare(new Error("EACCES: permission denied, open '/etc/x'"));
verifică("permisiune recunoscută", permisiune.fel === "permisiune");
verifică("403 = permisiune", umanizeazăEroare({ mesaj: "Forbidden", status: 403 }).fel === "permisiune");

const versiune = umanizeazăEroare("protocol version mismatch: client 1, server 2");
verifică("versiune recunoscută", versiune.fel === "versiune");

// Necunoscut: cinstit, nu ghicește, logul rămâne
const necunoscută = umanizeazăEroare("frobnicate exploded at quantum layer 7");
verifică("necunoscută marcată cinstit", necunoscută.fel === "necunoscută" && !necunoscută.cunoscută && necunoscută.titlu.includes("nu știu"));
verifică("necunoscută: log păstrat", necunoscută.log.includes("frobnicate"));
verifică("necunoscută: tot are pas următor", necunoscută.pasUrmător.length > 0);

verifică("eroare goală = necunoscută, fără crash", umanizeazăEroare("").fel === "necunoscută" && umanizeazăEroare(null).fel === "necunoscută");

// Contextul personalizează „ce nu s-a pierdut”
const cuContext = umanizeazăEroare("relay down", { ceNuSAaPierdut: "Draftul e salvat local." });
verifică("context respectat", cuContext.ceNuSAaPierdut === "Draftul e salvat local.");

console.log(`error-humanizer: ${trecute}/${total}`);
if (trecute !== total) process.exit(1);
