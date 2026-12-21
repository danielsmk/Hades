import { creeazăLedgerEgress } from "../src/egress-ledger.ts";
let trecute = 0, total = 0;
const verifică = (nume: string, cond: boolean) => { total++; if (cond) trecute++; else console.error(`✗ ${nume}`); };
const aruncă = (nume: string, fn: () => unknown) => { try { fn(); verifică(nume, false); } catch { verifică(nume, true); } };

let ceas = Date.parse("2026-12-21T10:00:00Z");
const ledger = creeazăLedgerEgress({ acum: () => ceas, ttlMs: 60_000 });

const local = ledger.înregistrează({ fel: "local", destinație: "127.0.0.1:8081", model: "heretic-9b", categorii: ["mesaj-utilizator"], payload: "salut" });
verifică("local: eticheta «n-a plecat nimic»", local.etichetă === "n-a plecat nimic");
verifică("local: bytes corecți", local.bytes === 5);
verifică("hash sha256 prezent", /^[0-9a-f]{64}$/.test(local.payloadHash));
verifică("payload brut absent din chitanță", !JSON.stringify(local).includes("salut"));

const cloud = ledger.înregistrează({ fel: "cloud", destinație: "api.deepseek.com", model: "deepseek-flash", categorii: ["cod", "memorie"], payload: "x".repeat(100) });
verifică("cloud: etichetă + bytes", cloud.etichetă.includes("cloud") && cloud.bytes === 100);

const sumar = ledger.sumarZilnic("2026-12-21");
verifică("sumar: 1 cloud / 1 local", sumar.apeluriCloud === 1 && sumar.apeluriLocale === 1);
verifică("sumar: bytes cloud", sumar.bytesCloud === 100);
verifică("sumar pe categorie", sumar.peCategorie["cod"]?.apeluri === 1);
verifică("sumar pe model", sumar.peModel["heretic-9b"]?.apeluri === 1);
verifică("sumar zi goală: n-a plecat nimic", ledger.sumarZilnic("2026-12-20").etichetă === "n-a plecat nimic azi");

// Fail-closed
aruncă("categorie necunoscută refuzată", () =>
  ledger.înregistrează({ fel: "cloud", destinație: "x", model: "m", categorii: ["secrete" as never], payload: "a" }));
aruncă("fără payload și fără hash refuzat", () =>
  ledger.înregistrează({ fel: "cloud", destinație: "x", model: "m", categorii: ["cod"] }));
aruncă("hash invalid refuzat", () =>
  ledger.înregistrează({ fel: "cloud", destinație: "x", model: "m", categorii: ["cod"], payloadBytes: 3, payloadHash: "abc" }));
aruncă("destinație goală refuzată", () =>
  ledger.înregistrează({ fel: "local", destinație: " ", model: "m", categorii: ["cod"], payload: "a" }));
verifică("refuzurile n-au înregistrat nimic", ledger.listă().length === 2);

// Precalculat + TTL/purge
const pre = ledger.înregistrează({ fel: "cloud", destinație: "api.x", model: "m", categorii: ["sistem"], payloadBytes: 7, payloadHash: "a".repeat(64) });
verifică("payload precalculat acceptat", pre.bytes === 7);
ceas += 61_000;
verifică("purge expiră tot (3)", ledger.curățăExpirate() === 3 && ledger.listă().length === 0);

console.log(`egress-ledger: ${trecute}/${total}`);
if (trecute !== total) process.exit(1);
