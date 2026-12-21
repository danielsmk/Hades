import { arbitreazaVram } from "../src/vram-arbiter.ts";
import { verifica, egal, raport } from "./harness.ts";

// Sigur: 9B q4 (~5,04 GB) + KV mic + overhead, în 8 GB cu rezervă
let r = arbitreazaVram({
  parametriMiliarde: 9, cuantizare: "q4", contextTokeni: 8192,
  kvBytesPerToken: 100_000, bugetGB: 8,
});
egal(r.verdict, "sigur", "9B q4 cu context mic = sigur în 8 GB");
egal(r.eticheta, "Sigur în VRAM", "etichetă românească");
verifica((r.estimareGB ?? 99) < 7.5, "estimarea lasă rezerva de 0,5 GB");
egal(r.necunoscute.length, 0, "nicio necunoscută la verdict sigur");

// Nu încape: 9B fp16 = 18 GB greutăți
r = arbitreazaVram({
  parametriMiliarde: 9, cuantizare: "fp16", contextTokeni: 4096,
  kvBytesPerToken: 100_000, bugetGB: 8,
});
egal(r.verdict, "nu-incapa", "9B fp16 nu încape în 8 GB");
verifica(r.alternative.some((a) => a.includes("q4")),
  "alternativa de cuantizare q4 e propusă cu estimare");
verifica(r.alternative.some((a) => a.includes("Offload")),
  "alternativa offload e propusă");
verifica(r.alternative.some((a) => a.includes("Amânare")),
  "alternativa amânare e propusă");

// Necunoscute = riscant, niciodată sigur
r = arbitreazaVram({ parametriMiliarde: 3, cuantizare: "q4", bugetGB: 8 });
egal(r.verdict, "riscant", "fără context/KV = riscant, nu sigur");
verifica(r.necunoscute.length > 0, "necunoscutele sunt numite");
r = arbitreazaVram({ bugetGB: 8 });
egal(r.verdict, "riscant", "fără date = riscant");
egal(r.estimareGB, undefined, "fără date = fără estimare inventată");
r = arbitreazaVram({
  parametriMiliarde: 9, contextTokeni: 8192, kvBytesPerToken: 100_000,
});
egal(r.verdict, "riscant", "fără cuantizare/dimensiune = riscant");

// Aproape de limită = riscant (încape, dar fără rezervă)
r = arbitreazaVram({
  dimensiuneModelGB: 6.2, contextTokeni: 8192, kvBytesPerToken: 100_000,
  overheadGB: 0.5, bugetGB: 8,
});
egal(r.verdict, "riscant", "aproape de limită = riscant");

// KV estimat din arhitectură
r = arbitreazaVram({
  parametriMiliarde: 7, cuantizare: "q4", contextTokeni: 4096,
  straturi: 32, dimensiuneAscunsa: 4096, bugetGB: 8,
});
egal(r.verdict, "sigur", "7B q4 + KV din arhitectură = sigur");
verifica((r.detalii.kvGB ?? 0) > 0, "KV calculat din straturi×dimensiune");

// Context uriaș împinge peste buget chiar cu model mic
r = arbitreazaVram({
  parametriMiliarde: 3, cuantizare: "q4", contextTokeni: 262_144,
  kvBytesPerToken: 100_000, bugetGB: 8,
});
egal(r.verdict, "nu-incapa", "KV de ~26 GB nu încape");

// Date invalide = riscant (fail-closed), buget implicit 8 GB
r = arbitreazaVram({ parametriMiliarde: -9, cuantizare: "q4" });
egal(r.verdict, "riscant", "parametri negativi = riscant");
egal(r.bugetGB, 8, "buget implicit 8 GB");

raport("vram-arbiter");
