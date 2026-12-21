// pocket-memory.ts — snapshot de fapte aprobate, semnat HMAC-SHA256 cu cheie
// injectată (WebCrypto, fără dependențe), căutare locală simplă cu sursă+dăță.
// Semnătură invalidă = refuz total. Faptele vechi sunt marcate „stale".

export interface FaptAprobat {
  id: string;
  text: string;
  sursa: string;
  /** Data faptului (ms, timp injectat de apelant). */
  dataMs: number;
}

export interface SnapshotMemorie {
  versiune: 1;
  creatLa: number;
  fapte: FaptAprobat[];
  /** HMAC-SHA256 hex peste serializarea canonică. */
  semnatura: string;
}

export interface RezultatCautare {
  id: string;
  text: string;
  sursa: string;
  dataMs: number;
  varstaMs: number;
  stare: "proaspat" | "stale";
  eticheta: string;
  scor: number;
}

export const VARSTA_STALE_IMPLICITA_MS = 30 * 24 * 60 * 60 * 1000;

function serializareCanonica(creatLa: number, fapte: FaptAprobat[]): string {
  const sortate = [...fapte]
    .sort((a, b) => a.id.localeCompare(b.id))
    .map((f) => ({ id: f.id, text: f.text, sursa: f.sursa, dataMs: f.dataMs }));
  return JSON.stringify({ versiune: 1, creatLa, fapte: sortate });
}

async function hmacHex(cheie: string, mesaj: string): Promise<string> {
  const enc = new TextEncoder();
  const k = await crypto.subtle.importKey(
    "raw", enc.encode(cheie), { name: "HMAC", hash: "SHA-256" }, false, ["sign"],
  );
  const sig = await crypto.subtle.sign("HMAC", k, enc.encode(mesaj));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function egalConstant(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function creeazaSnapshot(
  fapte: FaptAprobat[],
  cheie: string,
  acum: number,
): Promise<SnapshotMemorie> {
  if (!cheie) throw new Error("cheie-lipsa");
  if (fapte.length === 0) throw new Error("fapte-goale");
  const iduri = new Set<string>();
  for (const f of fapte) {
    if (!f.id || !f.text.trim() || !f.sursa.trim() || !Number.isFinite(f.dataMs)) {
      throw new Error(`fapt-invalid:${f.id || "fara-id"}`);
    }
    if (iduri.has(f.id)) throw new Error(`id-duplicat:${f.id}`);
    iduri.add(f.id);
  }
  const semnatura = await hmacHex(cheie, serializareCanonica(acum, fapte));
  return { versiune: 1, creatLa: acum, fapte: fapte.map((f) => ({ ...f })), semnatura };
}

export async function verificaSnapshot(
  snapshot: SnapshotMemorie,
  cheie: string,
): Promise<{ valid: boolean; motiv?: string }> {
  if (!cheie) return { valid: false, motiv: "cheie-lipsa" };
  if (snapshot.versiune !== 1 || !Array.isArray(snapshot.fapte) || !snapshot.semnatura) {
    return { valid: false, motiv: "format-invalid" };
  }
  // Validarea tipurilor INAINTE de HMAC: fail-closed, fara aruncari ulterioare.
  if (typeof snapshot.semnatura !== "string" || !Number.isFinite(snapshot.creatLa)) {
    return { valid: false, motiv: "format-invalid" };
  }
  for (const f of snapshot.fapte) {
    if (
      !f || typeof f !== "object" ||
      typeof f.id !== "string" || f.id.length === 0 ||
      typeof f.text !== "string" || f.text.length === 0 ||
      typeof f.sursa !== "string" || f.sursa.length === 0 ||
      typeof f.dataMs !== "number" || !Number.isFinite(f.dataMs)
    ) {
      return { valid: false, motiv: "format-invalid" };
    }
  }
  const asteptata = await hmacHex(cheie, serializareCanonica(snapshot.creatLa, snapshot.fapte));
  if (!egalConstant(asteptata, snapshot.semnatura)) {
    return { valid: false, motiv: "semnatura-invalida" };
  }
  return { valid: true };
}

/** Validare fail-closed a opțiunilor de căutare; null = valid. */
function valideazaOptiuni(
  acum: number,
  opt: unknown,
): { varstaStaleMs?: number; limita?: number } | null {
  if (typeof acum !== "number" || !Number.isFinite(acum)) return null;
  if (opt === undefined) return {};
  if (opt === null || typeof opt !== "object" || Array.isArray(opt)) return null;
  const o = opt as { varstaStaleMs?: unknown; limita?: unknown };
  if (o.varstaStaleMs !== undefined) {
    if (typeof o.varstaStaleMs !== "number" || !Number.isFinite(o.varstaStaleMs)) return null;
    if (o.varstaStaleMs < 0) return null;
  }
  if (o.limita !== undefined) {
    if (typeof o.limita !== "number" || !Number.isInteger(o.limita)) return null;
    if (o.limita < 1) return null;
  }
  return { varstaStaleMs: o.varstaStaleMs as number | undefined, limita: o.limita as number | undefined };
}

function normalizeaza(s: string): string {
  return s.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
}

export async function cautaInSnapshot(
  snapshot: SnapshotMemorie,
  cheie: string,
  interogare: string,
  acum: number,
  opt: { varstaStaleMs?: number; limita?: number } = {},
): Promise<{ ok: boolean; motiv?: string; rezultate: RezultatCautare[] }> {
  // Fail-closed: opțiuni invalide = refuz înainte de orice căutare.
  const optiuni = valideazaOptiuni(acum, opt);
  if (!optiuni) return { ok: false, motiv: "optiuni-invalide", rezultate: [] };

  const verificare = await verificaSnapshot(snapshot, cheie);
  if (!verificare.valid) return { ok: false, motiv: verificare.motiv, rezultate: [] };

  const termeni = normalizeaza(interogare).split(/\s+/).filter(Boolean);
  if (termeni.length === 0) return { ok: false, motiv: "interogare-goala", rezultate: [] };
  const pragStale = optiuni.varstaStaleMs ?? VARSTA_STALE_IMPLICITA_MS;

  const rezultate: RezultatCautare[] = [];
  for (const f of snapshot.fapte) {
    const textNorm = normalizeaza(f.text);
    const scor = termeni.filter((t) => textNorm.includes(t)).length;
    if (scor === 0) continue;
    const varstaMs = Math.max(0, acum - f.dataMs);
    const stare = varstaMs > pragStale ? "stale" : "proaspat";
    rezultate.push({
      id: f.id,
      text: f.text,
      sursa: f.sursa,
      dataMs: f.dataMs,
      varstaMs,
      stare,
      eticheta: stare === "stale" ? "Vechi (stale) — verifică înainte de folosire" : "Proaspăt",
      scor,
    });
  }
  rezultate.sort((a, b) => b.scor - a.scor || b.dataMs - a.dataMs);
  return { ok: true, rezultate: rezultate.slice(0, optiuni.limita ?? 10) };
}
