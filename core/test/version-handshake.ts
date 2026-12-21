import { handshakeVersiune, parseazaSemver } from "../src/version-handshake.ts";
import { verifica, egal, raport } from "./harness.ts";

// Semver strict
verifica(parseazaSemver("1.2.3"), "1.2.3 valid");
egal(parseazaSemver("v1.2.3"), undefined, "prefix v respins");
egal(parseazaSemver("01.2.3"), undefined, "zero în față respins");
egal(parseazaSemver("1.2"), undefined, "incomplet respins");
egal(parseazaSemver("1.2.3-beta"), undefined, "sufix respins");
egal(parseazaSemver(undefined), undefined, "lipsă = necunoscut");
egal(parseazaSemver(123), undefined, "non-string respins");

// Compatibil: protocol în interval, aprobări permise
let r = handshakeVersiune(
  { versiune: "0.24.0", protocol: 3 },
  { versiune: "0.19.0", protocol: 3, protocolMinim: 2, protocolMaxim: 4 });
egal(r.verdict, "compatibil", "protocol în interval = compatibil");
egal(r.aprobariPermise, true, "compatibil deschide aprobările");
egal(r.eticheta, "Compatibil", "etichetă românească");

// Fără interval declarat: doar protocolul exact
r = handshakeVersiune({ versiune: "1.0.0", protocol: 3 },
  { versiune: "1.0.0", protocol: 3 });
egal(r.verdict, "compatibil", "protocol exact = compatibil");
r = handshakeVersiune({ versiune: "1.0.0", protocol: 2 },
  { versiune: "1.0.0", protocol: 3 });
egal(r.verdict, "actualizare-necesara", "protocol mai vechi = actualizare");
egal(r.tintaActualizare, "aplicatie", "aplicația trebuie actualizată");
egal(r.aprobariPermise, false, "actualizarea ține aprobările închise");
r = handshakeVersiune({ versiune: "2.0.0", protocol: 9 },
  { versiune: "1.0.0", protocol: 3, protocolMinim: 2, protocolMaxim: 4 });
egal(r.tintaActualizare, "core", "protocol prea nou = core de actualizat");

// Versiune minimă de aplicație
r = handshakeVersiune({ versiune: "0.20.0", protocol: 3 },
  { versiune: "0.19.0", protocol: 3, versiuneMinimaAplicatie: "0.23.0" });
egal(r.verdict, "actualizare-necesara", "sub minimul de versiune = actualizare");
egal(r.tintaActualizare, "aplicatie", "ținta e aplicația");

// Necunoscut / invalid = blocat cinstit
for (const [app, core, mesaj] of [
  [{ protocol: 3 }, { versiune: "1.0.0", protocol: 3 }, "versiune app necunoscută"],
  [{ versiune: "1.0.0", protocol: 3 }, { protocol: 3 }, "versiune core necunoscută"],
  [{ versiune: "1.0.0" }, { versiune: "1.0.0", protocol: 3 }, "protocol app necunoscut"],
  [{ versiune: "1.0.0", protocol: 3 }, { versiune: "1.0.0" }, "protocol core necunoscut"],
  [{ versiune: "x", protocol: 3 }, { versiune: "1.0.0", protocol: 3 }, "versiune invalidă"],
  [{ versiune: "1.0.0", protocol: 3 },
   { versiune: "1.0.0", protocol: 3, protocolMinim: 5, protocolMaxim: 2 },
   "interval invalid"],
  [{ versiune: "1.0.0", protocol: 3 },
   { versiune: "1.0.0", protocol: 3, versiuneMinimaAplicatie: "junk" },
   "minim invalid"],
] as const) {
  const rez = handshakeVersiune(app, core);
  egal(rez.verdict, "blocat", `${mesaj} = blocat`);
  egal(rez.aprobariPermise, false, `${mesaj}: aprobări închise`);
}

raport("version-handshake");
