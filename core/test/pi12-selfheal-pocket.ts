import { verifica, egal, raport } from "./harness.ts";
import { creeazaAutoVindecare } from "../src/self-heal.ts";
import { creeazaSnapshot, verificaSnapshot, cautaInSnapshot } from "../src/pocket-memory.ts";
// 5 reporneste arunca => count 0, retry permis; health arunca dupa true => count 1 oprit
let incercari = 0;
const sh = creeazaAutoVindecare({ serviciiPermise: ["svc"] }, {
  reporneste: () => { incercari++; if (incercari === 1) throw new Error("spawn"); return true; },
  verificaSanatate: () => true,
});
const r1 = await sh.gestioneazaCadere({ nume: "svc", tip: "serviciu", la: 1 });
egal(sh.stare("svc").reporniri, 0, "5 throw la restart nu arde bugetul");
egal(sh.stare("svc").oprit, false, "5 throw la restart nu opreste");
const r2 = await sh.gestioneazaCadere({ nume: "svc", tip: "serviciu", la: 2 });
egal(r2.stare, "repornit-si-sanatos", "5 retry reuseste");
const sh2 = creeazaAutoVindecare({ serviciiPermise: ["svc"] }, {
  reporneste: () => true,
  verificaSanatate: () => { throw new Error("health"); },
});
await sh2.gestioneazaCadere({ nume: "svc", tip: "serviciu", la: 1 });
egal(sh2.stare("svc").reporniri, 1, "5 health throw dupa restart conteaza");
egal(sh2.stare("svc").oprit, true, "5 health throw opreste");
// 6 snapshot semnat cu text null => format-invalid, cautarea nu arunca
const bun = await creeazaSnapshot([{ id: "f1", text: "cafea", sursa: "test", dataMs: 1 }], "cheie-test", 10);
// semnam manual un snapshot cu tip gresit prin creeazaSnapshot ocolit: folosim semnatura
// recalculata nu e posibila din afara, deci testam validarea inainte de HMAC:
// snapshot cu text null si semnatura oarecare trebuie respins ca format-invalid, nu semnatura
const rau: any = { versiune: 1, creatLa: 10, semnatura: bun.semnatura,
  fapte: [{ id: "f1", text: null, sursa: "test", dataMs: 1 }] };
const v = await verificaSnapshot(rau, "cheie-test");
egal(v.valid, false, "6 invalid");
egal(v.motiv, "format-invalid", "6 motiv format-invalid inainte de HMAC");
const caut = await cautaInSnapshot(rau, "cheie-test", "cafea", 20);
egal(caut.ok, false, "6 cautare refuzata fara throw");
const rau2: any = { ...bun, fapte: [{ id: "f1", text: "cafea", sursa: "test", dataMs: "ieri" }] };
egal((await verificaSnapshot(rau2, "cheie-test")).motiv, "format-invalid", "6 dataMs non-numar format-invalid");
raport("pi12-selfheal-pocket");
