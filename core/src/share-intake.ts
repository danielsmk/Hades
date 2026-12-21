// Share-sheet nativ (2026-12-21): Share din orice app → card
// deduplicat cu sursă, fără copy-paste în chat. Logică pură, timp
// injectat, fără dependențe. Limite declarate: primește text/URL
// (nu fișiere/imagini — alea rămân felie separată); scanul de
// secrete e euristic pe tipare cunoscute, nu garanție; deduplicarea
// e pe conținut normalizat, nu semantică.

import { scaneazaLipire } from "./paste-guard.ts";

export interface SharePrimit {
  pachetSursa: string; // ex. com.instagram.android
  text?: string;
  url?: string;
  titlu?: string;
}

export interface CardShare {
  id: string; // hash de conținut normalizat
  sursa: string; // nume citibil sau pachetul brut
  titlu: string;
  text: string;
  url: string | null; // curățat de parametri de tracking
  primitLaMs: number;
  primitDeOri: number;
}

export interface StareShare {
  carduri: CardShare[]; // cele mai noi primele
}

export interface RezultatShare {
  stare: StareShare;
  acceptat: boolean;
  duplicat: boolean;
  card: CardShare | null;
  motiv: string; // gol la acceptare; motivul refuzului altfel
}

export const MAX_CARDURI = 100;
export const MAX_TEXT = 4000;

const SURSE_CUNOSCUTE: Record<string, string> = {
  "com.instagram.android": "Instagram",
  "com.twitter.android": "X",
  "com.google.android.youtube": "YouTube",
  "org.telegram.messenger": "Telegram",
  "com.whatsapp": "WhatsApp",
  "com.android.chrome": "Chrome",
  "org.mozilla.firefox": "Firefox",
  "com.github.android": "GitHub",
};

const PARAM_TRACKING = /^(utm_|fbclid$|gclid$|igshid$|si$|feature$|ref$)/i;

// Tipare de secret: refuzăm cardul întreg, nu-l stocăm redactat —
// secretul nu are ce căuta în coada de share.
const TIPARE_SECRET: RegExp[] = [
  /\bsk-[A-Za-z0-9_-]{16,}/,
  /\bghp_[A-Za-z0-9]{20,}/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(password|parola|token|secret)\s*[:=]\s*\S+/i,
];

export function stareInitiala(): StareShare {
  return { carduri: [] };
}

export function numeSursa(pachet: string): string {
  const curat = (pachet ?? "").trim();
  return SURSE_CUNOSCUTE[curat] ?? (curat || "necunoscută");
}

/** Scoate parametrii de tracking; URL invalid sau cu userinfo = null, nu ghicim. */
export function curataUrl(brut: string): string | null {
  try {
    const u = new URL(brut.trim());
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    // Fail-closed: username/parola în URL nu se curăță, se refuză.
    if (u.username || u.password) return null;
    for (const cheie of [...u.searchParams.keys()]) {
      if (PARAM_TRACKING.test(cheie)) u.searchParams.delete(cheie);
    }
    u.hash = "";
    return u.toString();
  } catch {
    return null;
  }
}

function normalizeaza(text: string): string {
  return text.replace(/\s+/g, " ").trim().toLowerCase();
}

/** FNV-1a 32-bit, hex — cheie de dedup, nu semnătură de securitate. */
export function cheieContinut(text: string, url: string | null): string {
  const baza = `${normalizeaza(text)}|${url ?? ""}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < baza.length; i++) {
    h ^= baza.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0");
}

function contineSecret(text: string): boolean {
  if (TIPARE_SECRET.some((t) => t.test(text))) return true;
  const garda = scaneazaLipire(text);
  return garda.blocat || garda.constatari.length > 0;
}

// Câmp text non-string sau absent → șir gol, nu ghicim.
function textSigur(v: unknown): string {
  return typeof v === "string" ? v : "";
}

export function primeste(
  stare: StareShare,
  primit: SharePrimit,
  acumMs: number,
): RezultatShare {
  const refuz = (motiv: string): RezultatShare => ({
    stare, acceptat: false, duplicat: false, card: null, motiv,
  });
  if (!Number.isFinite(acumMs) || acumMs < 0) return refuz("timp invalid");
  // null/undefined/non-obiect → refuz numit, fără throw.
  if (primit === null || typeof primit !== "object" || Array.isArray(primit))
    return refuz("pachet share invalid");

  const textBrut = textSigur(primit.text).trim();
  const urlBrut = textSigur(primit.url).trim();
  // Multe app-uri pun URL-ul în text; îl extragem dacă lipsește câmpul.
  const urlDinText = urlBrut ? null : textBrut.match(/https?:\/\/\S+/)?.[0] ?? null;
  const url = curataUrl(urlBrut || urlDinText || "");
  const text = (urlDinText ? textBrut.replace(urlDinText, "").trim() : textBrut)
    .slice(0, MAX_TEXT);

  if (!text && !url) return refuz("gol: nici text, nici URL valid");
  if (contineSecret(text) || (url !== null && contineSecret(url))) {
    return refuz("posibil secret în conținut — refuzat, nestocat");
  }

  const id = cheieContinut(text, url);
  const existent = stare.carduri.find((c) => c.id === id);
  if (existent) {
    const actualizat: CardShare = { ...existent, primitDeOri: existent.primitDeOri + 1 };
    const carduri = [actualizat, ...stare.carduri.filter((c) => c.id !== id)];
    return {
      stare: { carduri }, acceptat: true, duplicat: true,
      card: actualizat, motiv: "",
    };
  }

  const card: CardShare = {
    id,
    sursa: numeSursa(primit.pachetSursa),
    titlu: textSigur(primit.titlu).trim().slice(0, 200),
    text,
    url,
    primitLaMs: acumMs,
    primitDeOri: 1,
  };
  return {
    stare: { carduri: [card, ...stare.carduri].slice(0, MAX_CARDURI) },
    acceptat: true, duplicat: false, card, motiv: "",
  };
}
