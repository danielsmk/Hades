import {
  creeazaGrant, folosesteGrant, revocaGrant, stareGrant, formateazaCountdown,
} from "../src/expiring-grant.ts";
import { verifica, egal, raport } from "./harness.ts";

const T0 = 1_000_000;

// Creare validă + countdown
const creat = creeazaGrant({
  id: "g1", scope: ["fisiere:citire:/proiect"], ttlMs: 300_000,
  maxFolosiri: 2, acumMs: T0,
});
verifica(creat.creat, "grant valid creat");
if (!creat.creat) throw new Error("neasteptat");
const grant = creat.grant;
egal(stareGrant(grant, T0).stare, "activ", "activ la creare");
egal(stareGrant(grant, T0).msRamase, 300_000, "countdown = TTL");
egal(stareGrant(grant, T0).countdown, "expiră în 5 min", "countdown românesc");
egal(formateazaCountdown(45_000), "expiră în 45 s", "countdown secunde");
egal(formateazaCountdown(0), "expirat", "countdown zero");

// Folosire în scope și sub-scope; originalul imuabil
let f = folosesteGrant(grant, "fisiere:citire:/proiect", T0 + 1000);
egal(f.permis, true, "scope exact permis");
egal(f.folosiriRamase, 1, "o folosire consumată");
egal(grant.folosiriRamase, 2, "grantul original neatins (imuabil)");
f = folosesteGrant(f.grant, "fisiere:citire:/proiect/sub", T0 + 2000);
egal(f.permis, true, "sub-scope mai îngust permis");
egal(f.folosiriRamase, 0, "folosiri epuizate");
egal(stareGrant(f.grant, T0 + 2000).stare, "epuizat", "stare epuizat");
f = folosesteGrant(f.grant, "fisiere:citire:/proiect", T0 + 3000);
egal(f.permis, false, "peste max folosiri = refuz");

// Peste scope = refuz, fără consum
f = folosesteGrant(grant, "fisiere:scriere:/proiect", T0 + 1000);
egal(f.permis, false, "alt scope = refuz");
egal(f.folosiriRamase, 2, "refuzul nu consumă folosiri");
f = folosesteGrant(grant, "fisiere:citire", T0 + 1000);
egal(f.permis, false, "scope mai larg decât acordat = refuz");
f = folosesteGrant(grant, "*", T0 + 1000);
egal(f.permis, false, "wildcard cerut = refuz");

// Expirare automată la TTL
egal(stareGrant(grant, T0 + 300_000).stare, "expirat", "expirat exact la TTL");
f = folosesteGrant(grant, "fisiere:citire:/proiect", T0 + 300_001);
egal(f.permis, false, "folosire după expirare = refuz");

// Revocare
const revocat = revocaGrant(grant);
egal(stareGrant(revocat, T0).stare, "revocat", "stare revocat");
f = folosesteGrant(revocat, "fisiere:citire:/proiect", T0 + 1000);
egal(f.permis, false, "folosire după revocare = refuz");

// Creări respinse (fail-closed)
for (const [cerere, mesaj] of [
  [{ id: "g", scope: ["*"], ttlMs: 1000, maxFolosiri: 1, acumMs: T0 }, "wildcard"],
  [{ id: "g", scope: [], ttlMs: 1000, maxFolosiri: 1, acumMs: T0 }, "scope gol"],
  [{ id: "g", scope: ["a:b"], ttlMs: 0, maxFolosiri: 1, acumMs: T0 }, "TTL zero"],
  [{ id: "g", scope: ["a:b"], ttlMs: 7_200_000, maxFolosiri: 1, acumMs: T0 },
   "TTL peste plafonul de 1h"],
  [{ id: "g", scope: ["a:b"], ttlMs: 1000, maxFolosiri: 0, acumMs: T0 },
   "max folosiri zero"],
  [{ id: "", scope: ["a:b"], ttlMs: 1000, maxFolosiri: 1, acumMs: T0 }, "id gol"],
] as const) {
  egal(creeazaGrant(cerere).creat, false, `creare respinsă: ${mesaj}`);
}

// Timp necunoscut = refuz / expirat, nu activ
f = folosesteGrant(grant, "fisiere:citire:/proiect", Number.NaN);
egal(f.permis, false, "timp necunoscut = refuz");

raport("expiring-grant");
