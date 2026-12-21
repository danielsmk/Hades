/**
 * Rutare deterministă de intenție, ÎNAINTE de model/web (reparație
 * 2026-12-20, caz real: „întra pe aplicația deepseek” a plecat la
 * web_fetch pe deepseek.com). Regula Lord: aplicație pe telefon ≠ site.
 *
 * - „intră/deschide/pornește aplicația X”, „deschide X pe telefon”,
 *   „în aplicația X …” → intenție hands Android (propunere prin gate).
 * - „site-ul X”, „pagina X”, URL explicit, „caută pe web” → web.
 * - „deschide X” fără marker, X cunoscut ca aplicație → ambiguu:
 *   întrebare scurtă, niciodată ghicit, niciodată web tăcut.
 * - restul → none (misiune normală prin model).
 * Pur, fără I/O: testabil held-out pe fraze RO.
 */
export type IntentKind = "app" | "web" | "ambiguous" | "none";
export interface Intent {
  kind: IntentKind;
  /** Numele aplicației cerute (app/ambiguous), curățat. */
  appName?: string;
  /** Pachetul Android rezolvat din hartă, dacă e cunoscut. */
  packageName?: string;
  reason: string;
}

/** Hartă nume → pachet Android. Doar pachete cunoscute sigur. */
export const APP_PACKAGES: Record<string, string> = {
  deepseek: "com.deepseek.chat",
  whatsapp: "com.whatsapp",
  telegram: "org.telegram.messenger",
  instagram: "com.instagram.android",
  youtube: "com.google.android.youtube",
  gmail: "com.google.android.gm",
  chrome: "com.android.chrome",
  spotify: "com.spotify.music",
  maps: "com.google.android.apps.maps",
  "google maps": "com.google.android.apps.maps",
  facebook: "com.facebook.katana",
  messenger: "com.facebook.orca",
  tiktok: "com.zhiliaoapp.musically",
  signal: "org.thoughtcrime.securesms",
  netflix: "com.netflix.mediaclient",
  chatgpt: "com.openai.chatgpt",
  claude: "com.anthropic.claude",
  gemini: "com.google.android.apps.bard",
  discord: "com.discord",
  revolut: "com.revolut.revolut",
  x: "com.twitter.android",
  twitter: "com.twitter.android",
  // Verificat pe S20 real 2026-12-20: eticheta „Muse”, pachet aura.
  muse: "com.facebook.aura",
  "play store": "com.android.vending",
  "google play": "com.android.vending",
};

/** Aliasuri RO → etichete posibile în inventarul real al device-ului. */
export const APP_ALIASES: Record<string, string[]> = {
  notite: ["notite", "notes", "samsung notes", "google keep", "keep notes",
    "memo", "notion", "obsidian", "evernote", "onenote", "joplin"],
  note: ["notite", "notes", "samsung notes", "google keep", "keep notes"],
  muse: ["muse", "meta ai"],
  galerie: ["galerie", "gallery"],
  camera: ["camera", "foto"],
  setari: ["setari", "settings"],
  ceas: ["ceas", "clock"],
  calendar: ["calendar"],
  contacte: ["contacte", "contacts"],
  telefon: ["telefon", "phone"],
  mesaje: ["mesaje", "messages"],
  fisiere: ["fisiere", "files", "my files"],
};

/** Nume cunoscute ca aplicații chiar fără pachet static (muse, notițe…). */
export const KNOWN_APP_WORDS = new Set([
  ...Object.keys(APP_PACKAGES), ...Object.keys(APP_ALIASES),
]);

export interface InstalledApp { label: string; package_name: string }

/**
 * Rezolvă numele cerut din inventarul REAL raportat de device:
 * potrivire exactă pe etichetă normalizată, alias RO, apoi prefix.
 * Niciodată ghicit dincolo de aceste reguli.
 */
export function resolveFromInventory(
  appName: string, inventory: InstalledApp[],
): InstalledApp | undefined {
  const key = norm(appName).replace(/^(aplicatia|aplicatie|app-ul|app)\s+/, "").trim();
  // Nume gol / doar spații: nu potrivi eticheta goală din inventar.
  if (!key) return undefined;
  const wanted = [key, ...(APP_ALIASES[key] ?? [])];
  for (const w of wanted) {
    const hit = inventory.find((a) => norm(a.label) === w);
    if (hit) return hit;
  }
  // Eticheta conține numele ca cuvânt (ex. „DeepSeek Chat” pentru deepseek).
  for (const w of wanted) {
    const hit = inventory.find((a) =>
      norm(a.label).split(" ").includes(w) || norm(a.label).startsWith(`${w} `));
    if (hit) return hit;
  }
  return undefined;
}

const norm = (s: string) =>
  s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[„”"']/g, " ").replace(/\s+/g, " ").trim();

const POLITE_WORDS = /^(?:(?:te rog|acum|repede|va rog|te rog frumos|daca poti)(?:\s+|$))+$/;
const GENERIC_APP_WORDS = /^(?:aplicatia|aplicatie|app-ul|app)$/;
const isEmptyAppName = (s: string) => {
  const curat = stripLeading(s);
  return !curat || GENERIC_APP_WORDS.test(norm(curat));
};

function resolvePackage(appName: string): string | undefined {
  const key = norm(appName).replace(/^(aplicatia|aplicatie|app-ul|app)\s+/, "").trim();
  if (APP_PACKAGES[key]) return APP_PACKAGES[key];
  // Potrivire pe primul cuvânt cunoscut (ex. „deepseek chat” → deepseek).
  for (const name of Object.keys(APP_PACKAGES)) {
    if (key === name || key.startsWith(`${name} `)) return APP_PACKAGES[name];
  }
  return undefined;
}

const cleanApp = (s: string) => {
  let curat = s.replace(/[.!?]+$/, "").trim();
  // Taie repetat sufixele de politețe/urgență până la stabil.
  for (;;) {
    const urmator = curat.replace(/\s+(te rog|acum|repede)$/i, "").replace(/[.!?]+$/, "").trim();
    if (urmator === curat) break;
    curat = urmator;
  }
  // Lanț de politețe/urgență care e TOT șirul („te rog acum repede”) → gol.
  if (POLITE_WORDS.test(norm(curat))) return "";
  return curat;
};

/** Taie un prefix de politețe/urgență („te rog deschide X”) și normalizează. */
const stripLeading = (s: string) => cleanApp(norm(s).replace(/^(?:te rog|acum|repede|va rog|te rog frumos|daca poti)(?:\s+|$)+/, ""));

/** Marker web explicit: URL, site/pagină, căutare web numită. */
function isWebIntent(t: string): boolean {
  return /https?:\/\/|www\.[a-z0-9-]+\.[a-z]{2,}/.test(t)
    || /\b(site-ul|siteul|pagina|paginii|website|web-ul)\b/.test(t)
    || /\b(cauta|caută|citeste|citește|deschide|intra|intră)\b[^.]*\b(pe web|pe net|pe internet|online)\b/.test(t)
    || /\b(cauta|caută)\b[^.]*\b(pe google|google)\b/.test(t);
}

/** Formele explicite „aplicația X”; întoarce null dacă numele rămâne gol. */
function matchAppIntent(t: string): { appName: string; reason: string } | null {
  const reguli: Array<[RegExp, string]> = [
    [/\b(?:intra|deschide|porneste|lanseaza|acceseaza|du-ma in|mergi in)\s+(?:in\s+|pe\s+)?(?:aplicatia|aplicatie|app-ul|app)\s+(.+)$/, "verb + aplicația X"],
    [/\bin\s+(?:aplicatia|aplicatie|app-ul|app)\s+([a-z0-9 ]+?)(?:\s+(?:si|scrie|trimite|cauta|deschide|apasa|verifica)\b.*)?$/, "în aplicația X"],
    // „deschide X pe telefon / în telefon”
    [/\b(?:deschide|intra|porneste|lanseaza)\s+(?:in\s+|pe\s+)?(.+?)\s+(?:pe|in)\s+telefon\b/, "X pe telefon"],
    // „aplicația X” singură cu verb la final / cerere scurtă
    [/^(?:aplicatia|aplicatie|app-ul|app)\s+(.+)$/, "aplicația X"],
  ];
  for (const [re, reason] of reguli) {
    const hit = t.match(re);
    if (!hit) continue;
    const appName = stripLeading(hit[1]!);
    if (!isEmptyAppName(appName)
        && !GENERIC_APP_WORDS.test(norm(appName))) return { appName, reason };
  }
  return null;
}

export function classifyIntent(raw: string): Intent {
  const text = raw.trim();
  const t = norm(text);
  if (!t) return { kind: "none", reason: "gol" };

  // 1) Web explicit bate orice: URL, site/pagină, căutare web numită.
  if (isWebIntent(t)) {
    return { kind: "web", reason: "marker web explicit" };
  }

  // 2) Aplicație explicită: „aplicația X” cu verb de deschidere sau
  //    „în aplicația X” (context de acțiune în app).
  const appExplicit = matchAppIntent(t);
  if (appExplicit) {
    const { appName, reason } = appExplicit;
    return { kind: "app", appName, packageName: resolvePackage(appName), reason };
  }

  // 3) „deschide X” = aplicație, determinist (reparație 2026-12-20 seara:
  //    „muse”/„deschide aplicația notițe” ajungeau la model, care refuza
  //    generic). Excepții: fișier/link explicit → misiune normală.
  const m = t.match(/\b(?:deschide|intra|porneste|lanseaza|acceseaza)\s+(?:in\s+|pe\s+)?(.+)$/);
  if (m) {
    const appName = stripLeading(m[1]!);
    if (!isEmptyAppName(appName)
        && !GENERIC_APP_WORDS.test(norm(appName))
        && !/^(fisierul|fiserul|documentul|linkul|link-ul)\b/.test(appName)
        && !/\.[a-z0-9]{2,4}$/.test(appName)
        && appName.split(" ").length <= 4) {
      return { kind: "app", appName, packageName: resolvePackage(appName),
        reason: "deschide X = aplicație pe telefon" };
    }
  }

  // 4) Nume singur cunoscut ca aplicație („muse”, „deepseek”) → întrebare
  //    scurtă, niciodată model liber care refuză generic.
  if (KNOWN_APP_WORDS.has(t)) {
    return { kind: "ambiguous", appName: t, packageName: resolvePackage(t),
      reason: "nume singur de aplicație" };
  }

  return { kind: "none", reason: "fără marker app/web" };
}

/** True dacă numele rezolvă la un pachet Android cunoscut (fără ghicit). */
export function isKnownApp(name: string): boolean {
  return resolvePackage(name) !== undefined;
}

/** Numele de aplicații cunoscute, sortate (pentru mesaje de ajutor). */
export function knownAppNames(): string[] {
  return Object.keys(APP_PACKAGES).sort();
}
