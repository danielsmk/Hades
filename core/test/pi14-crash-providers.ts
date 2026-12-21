import { CutieNeagraCrash } from "../src/crash-blackbox.ts";
import { ProviderBudgetTracker, ProviderBudgetError, runWithFallback } from "../src/providers.ts";
import type { ProviderConfig } from "../src/providers.ts";
import { verifica, egal, raport } from "./harness.ts";

// 3. crash: raport invalid din JSON nu se pregateste; detalii re-redactate
const cutie = new CutieNeagraCrash();
verifica(cutie.pregatesteTrimitere({} as never, true).pregatit === false, "raport {} refuzat");
const raportValid = {
  eticheta: "Raport de crash pregătit", generatLaMs: 1000, necesitaConsimtamant: true,
  evenimente: [{ tip: "crash", laMs: 900, detalii: { token: "abc-secret", mesaj: "text privat", cod: 7 } }],
};
const preg = cutie.pregatesteTrimitere(raportValid as never, true);
verifica(preg.pregatit === true, "raport valid pregatit");
if (preg.pregatit) {
  const d = preg.incarcatura.evenimente[0]!.detalii;
  egal(d.token, "[redactat]", "token re-redactat la pregatire");
  egal(d.mesaj, "[redactat]", "mesaj re-redactat la pregatire");
  egal(d.cod, 7, "detaliu benign pastrat");
}
verifica(cutie.pregatesteTrimitere({ ...raportValid, necesitaConsimtamant: false } as never, true).pregatit === false,
  "necesitaConsimtamant!==true refuzat");
verifica(cutie.pregatesteTrimitere({ ...raportValid, generatLaMs: NaN } as never, true).pregatit === false,
  "generatLaMs NaN refuzat");
verifica(cutie.pregatesteTrimitere({ ...raportValid, evenimente: [{ tip: " ", laMs: 1, detalii: {} }] } as never, true).pregatit === false,
  "eveniment invalid refuzat");

// 4. providers: fallback sare epuizatul inainte de attempt
const cfg = (id: string): ProviderConfig => ({
  id, kind: "cloud", baseUrl: "https://x", model: "m", contextTokens: 1000,
  budgetDailyTokens: 100, enabled: true,
});
const budgets = new ProviderBudgetTracker(() => new Date(2026, 11, 21));
budgets.record("p2", 100);
const incercati: string[] = [];
const rez = await runWithFallback([cfg("p1"), cfg("p2"), cfg("p3")], async (p) => {
  incercati.push(p.id);
  if (p.id === "p1") throw new Error("boom");
  return "ok-" + p.id;
}, { budgets, now: new Date(2026, 11, 21) } as never);
egal(incercati.join(","), "p1,p3", "p2 epuizat sarit fara attempt");
egal(rez.provider.id, "p3", "provider final p3");
verifica(rez.fallbacks.some((f) => f.from === "p2" && f.to === "p3" && f.reason === "budget_exceeded"),
  "eveniment fallback budget_exceeded p2->p3");
budgets.record("p1", 100); budgets.record("p3", 100);
const incercati2: string[] = [];
let aruncat: unknown = null;
try {
  await runWithFallback([cfg("p1"), cfg("p2")], async (p) => { incercati2.push(p.id); return "x"; },
    { budgets, now: new Date(2026, 11, 21) } as never);
} catch (e) { aruncat = e; }
egal(incercati2.length, 0, "toti epuizati: zero attempt");
verifica(aruncat instanceof ProviderBudgetError, "toti epuizati: ProviderBudgetError");
raport("pi14-crash-providers");
