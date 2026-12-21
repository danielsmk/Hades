import { verificaLink, verificaLinkuri, extrageTitlu } from "../src/link-check.ts";
import { verifica, egal, raport } from "./harness.ts";

let apeluri = 0;
const fetchOk = async () => { apeluri++; return { status: 200, titlu: "Exemplu" }; };

// Viu, cu titlu furnizat de fetch
let r = await verificaLink("https://exemplu.ro/pagina", { fetchFn: fetchOk });
egal(r.stare, "viu", "200 = viu");
egal(r.titlu, "Exemplu", "titlul furnizat e păstrat");
egal(r.eticheta, "Link viu", "etichetă românească");

// Titlu extras din fragment
r = await verificaLink("https://exemplu.ro", {
  fetchFn: async () => ({ status: 200, fragmentCorp: "<html><title>  Titlu   X </title>" }),
});
egal(r.titlu, "Titlu X", "titlu extras și normalizat");
egal(extrageTitlu("<p>fără</p>"), undefined, "fără titlu = undefined");

// Secret în query: respins, fetch neapelat, secretul nu apare în rezultat
apeluri = 0;
r = await verificaLink("https://exemplu.ro/?api_key=SECRET123&x=1", { fetchFn: fetchOk });
egal(r.stare, "respins", "secret în query = respins");
egal(apeluri, 0, "fetch neapelat pentru URL cu secret");
verifica(!JSON.stringify(r).includes("SECRET123"), "secretul nu e ecou în rezultat");
verifica(r.urlAfisat.includes("api_key=redactat"), "URL afișat redactat");

// Credențiale încorporate și protocol nepermis
r = await verificaLink("https://user:parola@exemplu.ro/", { fetchFn: fetchOk });
egal(r.stare, "respins", "credențiale în URL = respins");
verifica(!JSON.stringify(r).includes("parola"), "parola nu e ecou");
r = await verificaLink("ftp://exemplu.ro/f", { fetchFn: fetchOk });
egal(r.stare, "respins", "ftp = respins");
r = await verificaLink("nu e url", { fetchFn: fetchOk });
egal(r.stare, "respins", "URL invalid = respins");

// Mort / eroare / timeout = neverificat, nu viu
r = await verificaLink("https://exemplu.ro/lipsa", { fetchFn: async () => ({ status: 404 }) });
egal(r.stare, "neverificat", "404 = neverificat");
r = await verificaLink("https://exemplu.ro", {
  fetchFn: async () => { throw new Error("rețea căzută"); },
});
egal(r.stare, "neverificat", "eroare de rețea = neverificat");
r = await verificaLink("https://exemplu.ro", {
  timeoutMs: 20,
  fetchFn: () => new Promise(() => {}), // nu răspunde niciodată
});
egal(r.stare, "neverificat", "timeout = neverificat");
verifica(r.motiv.includes("20 ms"), "motivul numește timeout-ul");

// Redirect suspect: alt domeniu, downgrade, spre login, nerezolvat
r = await verificaLink("https://exemplu.ro/a", {
  fetchFn: async () => ({ status: 200, urlFinal: "https://alt-domeniu.ro/a" }),
});
egal(r.stare, "neverificat", "redirect pe alt domeniu = neverificat");
r = await verificaLink("https://exemplu.ro/a", {
  fetchFn: async () => ({ status: 200, urlFinal: "http://exemplu.ro/a" }),
});
egal(r.stare, "neverificat", "https→http = neverificat");
r = await verificaLink("https://exemplu.ro/a", {
  fetchFn: async () => ({ status: 200, urlFinal: "https://exemplu.ro/login" }),
});
egal(r.stare, "neverificat", "redirect spre login = neverificat");
r = await verificaLink("https://exemplu.ro/a", { fetchFn: async () => ({ status: 302 }) });
egal(r.stare, "neverificat", "302 nerezolvat = neverificat");
r = await verificaLink("https://exemplu.ro/a", {
  fetchFn: async () => ({ status: 200, urlFinal: "https://exemplu.ro/b", titlu: "B" }),
});
egal(r.stare, "viu", "redirect pe același domeniu = viu");

// Mărginire de mărime
r = await verificaLink("https://exemplu.ro/mare", {
  maxBytes: 100, fetchFn: async () => ({ status: 200, lungimeContinut: 5000 }),
});
egal(r.stare, "neverificat", "conținut peste limită = neverificat");

// Lot cu concurență mărginită, ordinea păstrată
const lot = await verificaLinkuri(
  ["https://a.ro", "https://b.ro/?token=x", "https://c.ro"],
  { fetchFn: fetchOk, concurenta: 2 });
egal(lot.length, 3, "lotul întoarce toate rezultatele");
egal(lot[0]?.stare, "viu", "lot[0] viu");
egal(lot[1]?.stare, "respins", "lot[1] respins (secret)");
egal(lot[2]?.stare, "viu", "lot[2] viu");

raport("link-check");
