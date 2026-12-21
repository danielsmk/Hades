// Verificare linkuri http/https cu fetch injectat. Fail-closed:
// orice dubiu (mort, timeout, redirect suspect, prea mare) = „neverificat",
// niciodată „viu". URL-urile cu secrete în query sunt respinse fără fetch.

export interface RaspunsFetch {
  status: number;
  /** URL-ul final după redirecturi, dacă fetch-ul îl raportează. */
  urlFinal?: string;
  /** Titlul, dacă fetch-ul l-a extras deja. */
  titlu?: string;
  /** Fragment mărginit din corp, pentru extragerea titlului. */
  fragmentCorp?: string;
  /** Content-Length raportat, dacă există. */
  lungimeContinut?: number;
}

export type FetchInjectat = (
  url: string,
  optiuni: { semnal?: AbortSignal },
) => Promise<RaspunsFetch>;

export interface OptiuniVerificare {
  fetchFn: FetchInjectat;
  timeoutMs?: number; // implicit 5_000, plafonat la 30_000
  maxBytes?: number; // implicit 65_536, plafonat la 1_048_576
}

export type StareLink = "viu" | "neverificat" | "respins";

export interface RezultatLink {
  stare: StareLink;
  eticheta: string;
  /** URL-ul afișabil, cu valorile sensibile redactate. */
  urlAfisat: string;
  titlu?: string;
  statusHttp?: number;
  motiv: string;
}

const CHEI_SECRETE = new Set([
  "token", "access_token", "refresh_token", "id_token", "api_key", "apikey",
  "key", "secret", "client_secret", "password", "passwd", "pwd", "auth",
  "authorization", "bearer", "session", "sessionid", "cookie", "signature",
  "sig", "credential", "credentials", "private", "code", "otp",
]);

function esteCheieSecreta(cheie: string): boolean {
  const k = cheie.toLowerCase();
  return CHEI_SECRETE.has(k) || k.endsWith("_token") || k.endsWith("_secret") || k.endsWith("_key");
}

/** Redactează valorile sensibile din query; nu întoarce niciodată secretul. */
export function redacteazaUrl(url: URL): string {
  const copie = new URL(url.toString());
  copie.username = "";
  copie.password = "";
  for (const cheie of [...copie.searchParams.keys()]) {
    if (esteCheieSecreta(cheie)) copie.searchParams.set(cheie, "redactat");
  }
  copie.hash = "";
  return copie.toString();
}

export function extrageTitlu(fragmentHtml: string): string | undefined {
  const m = fragmentHtml.match(/<title[^>]*>([^<]{1,300})<\/title>/i);
  const titlu = m?.[1]?.replace(/\s+/g, " ").trim();
  return titlu ? titlu : undefined;
}

function rezultat(
  stare: StareLink, urlAfisat: string, motiv: string,
  extra: Partial<RezultatLink> = {},
): RezultatLink {
  let eticheta: string;
  if (stare === "viu") eticheta = "Link viu";
  else if (stare === "respins") eticheta = "Link respins";
  else eticheta = "Link neverificat";
  return { stare, eticheta, urlAfisat, motiv, ...extra };
}

function redirectSuspect(initial: URL, urlFinal: string | undefined): string | undefined {
  if (!urlFinal) return undefined;
  let final: URL;
  try { final = new URL(urlFinal); } catch { return "URL final invalid după redirect"; }
  if (final.protocol !== "http:" && final.protocol !== "https:")
    return "Redirect spre protocol nepermis";
  if (initial.protocol === "https:" && final.protocol === "http:")
    return "Redirect suspect: coborâre de la https la http";
  if (final.origin !== initial.origin)
    return "Redirect suspect: alt domeniu decât cel inițial";
  if (/\/(login|signin|auth|oauth)(\/|$|\?)/i.test(final.pathname) &&
      !/\/(login|signin|auth|oauth)(\/|$|\?)/i.test(initial.pathname))
    return "Redirect suspect: spre pagină de autentificare";
  for (const cheie of final.searchParams.keys()) {
    if (esteCheieSecreta(cheie))
      return `Redirect suspect: query final cu posibil secret („${cheie}”)`;
  }
  if (final.hash && /(token|secret|password|auth)=/i.test(final.hash))
    return "Redirect suspect: fragment final cu posibil secret";
  return undefined;
}

/** NaN/nepozitiv/noufinit -> implicit, apoi plafonare la [1, plafon]. */
function numarValid(valoare: number | undefined, implicit: number, plafon: number): number {
  const v = typeof valoare === "number" && Number.isFinite(valoare) && valoare > 0
    ? valoare : implicit;
  return Math.min(Math.max(v, 1), plafon);
}

export async function verificaLink(
  urlBrut: string, optiuni: OptiuniVerificare,
): Promise<RezultatLink> {
  let url: URL;
  try { url = new URL(urlBrut); } catch {
    return rezultat("respins", "[URL invalid]", "URL-ul nu poate fi interpretat");
  }
  const afisat = redacteazaUrl(url);
  if (url.protocol !== "http:" && url.protocol !== "https:")
    return rezultat("respins", afisat, "Doar linkurile http/https sunt verificate");
  if (url.username || url.password)
    return rezultat("respins", afisat, "URL-ul conține credențiale încorporate");
  for (const cheie of url.searchParams.keys()) {
    if (esteCheieSecreta(cheie))
      return rezultat("respins", afisat,
        `URL-ul conține un posibil secret în query („${cheie}”); nu a fost accesat`);
  }
  if (url.hash && /(token|secret|password|auth)=/i.test(url.hash))
    return rezultat("respins", afisat, "URL-ul conține un posibil secret în fragment");
  if (typeof optiuni?.fetchFn !== "function")
    return rezultat("neverificat", afisat,
      "Configurare lipsă: fetchFn trebuie injectat (funcție)");

  const timeoutMs = numarValid(optiuni.timeoutMs, 5_000, 30_000);
  const maxBytes = numarValid(optiuni.maxBytes, 65_536, 1_048_576);
  const controler = new AbortController();
  let cronometru: ReturnType<typeof setTimeout> | undefined;
  const expirare = new Promise<never>((_, respinge) => {
    cronometru = setTimeout(() => {
      controler.abort();
      respinge(new Error("timeout"));
    }, timeoutMs);
  });

  let raspuns: RaspunsFetch;
  try {
    raspuns = await Promise.race([
      optiuni.fetchFn(url.toString(), { semnal: controler.signal }),
      expirare,
    ]);
  } catch (e) {
    const motiv = e instanceof Error && e.message === "timeout"
      ? `Fără răspuns în ${timeoutMs} ms` : "Eroare de rețea la accesare";
    return rezultat("neverificat", afisat, motiv);
  } finally {
    if (cronometru) clearTimeout(cronometru);
  }

  if (!Number.isInteger(raspuns.status) || raspuns.status < 100 || raspuns.status > 599)
    return rezultat("neverificat", afisat, "Răspuns fără status HTTP valid");
  if (raspuns.lungimeContinut !== undefined &&
      (!Number.isFinite(raspuns.lungimeContinut) || raspuns.lungimeContinut > maxBytes))
    return rezultat("neverificat", afisat,
      `Conținut peste limita de ${maxBytes} octeți`, { statusHttp: raspuns.status });
  if (raspuns.fragmentCorp !== undefined && raspuns.fragmentCorp.length > maxBytes)
    return rezultat("neverificat", afisat,
      `Fragment de corp peste limita de ${maxBytes} octeți`, { statusHttp: raspuns.status });

  const suspect = redirectSuspect(url, raspuns.urlFinal);
  if (suspect) return rezultat("neverificat", afisat, suspect, { statusHttp: raspuns.status });
  if (raspuns.status >= 300 && raspuns.status < 400)
    return rezultat("neverificat", afisat,
      "Redirect nerezolvat de fetch; destinația nu e confirmată", { statusHttp: raspuns.status });
  if (raspuns.status < 200 || raspuns.status >= 300)
    return rezultat("neverificat", afisat,
      `Serverul a răspuns cu ${raspuns.status}`, { statusHttp: raspuns.status });

  const titlu = raspuns.titlu?.replace(/\s+/g, " ").trim().slice(0, 300) ||
    (raspuns.fragmentCorp ? extrageTitlu(raspuns.fragmentCorp) : undefined);
  return rezultat("viu", afisat, "Serverul a răspuns cu succes",
    { statusHttp: raspuns.status, ...(titlu ? { titlu } : {}) });
}

/** Verificare în lot, cu concurență mărginită (implicit 4, plafon 16). */
export async function verificaLinkuri(
  urluri: readonly string[],
  optiuni: OptiuniVerificare & { concurenta?: number },
): Promise<RezultatLink[]> {
  const concurenta = numarValid(optiuni.concurenta, 4, 16);
  const rezultate: RezultatLink[] = new Array(urluri.length);
  let urmatorul = 0;
  async function lucrator(): Promise<void> {
    while (urmatorul < urluri.length) {
      const i = urmatorul++;
      rezultate[i] = await verificaLink(urluri[i]!, optiuni);
    }
  }
  await Promise.all(Array.from(
    { length: Math.min(concurenta, urluri.length) }, lucrator));
  return rezultate;
}
