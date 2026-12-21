import { handshakeVersiune } from "../src/version-handshake.ts";
import { creeazaRegistruTwin } from "../src/twin-test.ts";
import { verifica, egal, raport } from "./harness.ts";

// 5. protocol 0 invalid (rezervat), nu deschide aprobari
let r = handshakeVersiune({ versiune: "1.0.0", protocol: 0 }, { versiune: "1.0.0", protocol: 0 });
egal(r.verdict, "blocat", "protocol 0/0 blocat"); egal(r.aprobariPermise, false, "aprobari inchise la protocol 0");
r = handshakeVersiune({ versiune: "1.0.0", protocol: 1 },
  { versiune: "1.0.0", protocol: 1, protocolMinim: 0, protocolMaxim: 2 });
egal(r.verdict, "blocat", "protocolMinim 0 = interval invalid blocat");
r = handshakeVersiune({ versiune: "1.0.0", protocol: 1 }, { versiune: "1.0.0", protocol: 1 });
egal(r.verdict, "compatibil", "protocol 1 exact ramane compatibil");

// 8. twin: la NaN/Infinity respins fara consum; serie determinista la egalitate (id)
const reg = creeazaRegistruTwin();
reg.adauga({ id: "b", subiect: "s", predictie: "p", incredere: 0.9, fapteFolosite: ["f"], creataLa: 100 });
reg.adauga({ id: "a", subiect: "s", predictie: "p", incredere: 0.9, fapteFolosite: ["f"], creataLa: 100 });
let e = reg.evalueaza("a", { corect: true, la: NaN });
verifica(e.ok === false && e.motiv === "timp-invalid", "la NaN respins timp-invalid");
e = reg.evalueaza("a", { corect: true, la: Infinity });
verifica(e.ok === false && e.motiv === "timp-invalid", "la Infinity respins");
verifica(reg.evalueaza("b", { corect: true, la: 200 }).ok, "b evaluat corect la 200");
verifica(reg.evalueaza("a", { corect: false, la: 200 }).ok, "a evaluabil dupa respingeri (neconsumat)");
const serie = reg.serieFidelitate();
egal(serie.length, 2, "serie 2 puncte");
egal(serie[0]!.acuratete, 0, "egalitate la: a (id) primul, acuratete 0");
egal(serie[1]!.acuratete, 0.5, "apoi b, acuratete 0.5");
raport("pi14-handshake-twin");
