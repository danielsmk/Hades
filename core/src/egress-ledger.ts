// egress-ledger.ts — chitanță per apel cloud/local. Fără payload brut în ledger.
import { createHash } from "node:crypto";

export const CATEGORII_CUNOSCUTE = [
  "mesaj-utilizator", "memorie", "cod", "fișier", "imagine", "audio", "unealtă", "sistem",
] as const;
export type Categorie = (typeof CATEGORII_CUNOSCUTE)[number];
export type FelDestinație = "cloud" | "local";

export interface ApelEgress {
  fel: FelDestinație;
  destinație: string;          // ex. "api.deepseek.com" sau "127.0.0.1:8081"
  model: string;
  categorii: Categorie[];
  /** Payload-ul e folosit doar pentru hash + mărime; NU se stochează. */
  payload?: string | Uint8Array;
  /** Alternativă precalculată (ambele obligatorii împreună). */
  payloadBytes?: number;
  payloadHash?: string;        // sha256 hex, 64 caractere
}

export interface Chitanță {
  id: string;
  la: string;                  // ISO
  fel: FelDestinație;
  destinație: string;
  model: string;
  categorii: Categorie[];
  bytes: number;
  payloadHash: string;
  etichetă: string;            // local: „n-a plecat nimic”
  expirăLa: string;            // ISO
}

export interface SumarZilnic {
  zi: string;                  // YYYY-MM-DD (UTC)
  apeluriCloud: number;
  apeluriLocale: number;
  bytesCloud: number;
  bytesLocali: number;
  peCategorie: Record<string, { apeluri: number; bytes: number }>;
  peModel: Record<string, { apeluri: number; bytes: number }>;
  etichetă: string;
}

export interface LedgerEgress {
  înregistrează(apel: ApelEgress): Chitanță;
  listă(): Chitanță[];
  sumarZilnic(zi?: string): SumarZilnic;
  /** Șterge chitanțele expirate; întoarce câte a șters. */
  curățăExpirate(): number;
}

const TTL_IMPLICIT_MS = 30 * 24 * 60 * 60 * 1000;

export function creeazăLedgerEgress(opțiuni: {
  acum?: () => number;
  ttlMs?: number;
} = {}): LedgerEgress {
  const acum = opțiuni.acum ?? (() => Date.now());
  const ttlMs = opțiuni.ttlMs ?? TTL_IMPLICIT_MS;
  if (!Number.isFinite(ttlMs) || ttlMs <= 0) throw new Error("TTL invalid: trebuie să fie pozitiv.");
  const chitanțe: Chitanță[] = [];
  let contor = 0;

  /** Ceas finit obligatoriu: altfel RangeError la ISO, refuz înainte de contor. */
  function ceasValid(): number {
    const t = acum();
    if (typeof t !== "number" || !Number.isFinite(t))
      throw new Error(`Ceas invalid: ${String(t)}`);
    // ISO acceptă ±8.64e15 ms; peste aruncă RangeError.
    if (Math.abs(t) > 8.64e15) throw new Error(`Ceas invalid: ${String(t)}`);
    return t;
  }

  function înregistrează(apel: ApelEgress): Chitanță {
    // Fail-closed: orice câmp nevalid = refuz, nimic înregistrat.
    if (apel.fel !== "cloud" && apel.fel !== "local")
      throw new Error(`Fel de destinație necunoscut: ${String(apel.fel)}`);
    if (!apel.destinație?.trim()) throw new Error("Destinație lipsă: refuz înregistrarea.");
    if (!apel.model?.trim()) throw new Error("Model lipsă: refuz înregistrarea.");
    if (!Array.isArray(apel.categorii) || apel.categorii.length === 0)
      throw new Error("Categorii lipsă: refuz înregistrarea.");
    for (const c of apel.categorii)
      if (!(CATEGORII_CUNOSCUTE as readonly string[]).includes(c))
        throw new Error(`Categorie necunoscută refuzată: ${String(c)}`);

    let bytes: number, payloadHash: string;
    if (apel.payload !== undefined) {
      const buf = typeof apel.payload === "string" ? Buffer.from(apel.payload, "utf8") : Buffer.from(apel.payload);
      bytes = buf.byteLength;
      payloadHash = createHash("sha256").update(buf).digest("hex");
    } else if (apel.payloadBytes !== undefined && apel.payloadHash !== undefined) {
      if (!Number.isInteger(apel.payloadBytes) || apel.payloadBytes < 0)
        throw new Error("payloadBytes invalid.");
      if (!/^[0-9a-f]{64}$/.test(apel.payloadHash))
        throw new Error("payloadHash invalid: aștept sha256 hex (64 caractere).");
      bytes = apel.payloadBytes;
      payloadHash = apel.payloadHash;
    } else {
      throw new Error("Lipsește payload-ul sau perechea payloadBytes+payloadHash: refuz.");
    }

    const t = ceasValid();
    const chitanță: Chitanță = {
      id: `egress-${contor + 1}-${payloadHash.slice(0, 8)}`,
      la: new Date(t).toISOString(),
      fel: apel.fel,
      destinație: apel.destinație.trim(),
      model: apel.model.trim(),
      categorii: [...new Set(apel.categorii)],
      bytes,
      payloadHash,
      etichetă: apel.fel === "local" ? "n-a plecat nimic" : "a plecat spre cloud",
      expirăLa: new Date(t + ttlMs).toISOString(),
    };
    contor++;
    chitanțe.push(chitanță);
    return { ...chitanță, categorii: [...chitanță.categorii] };
  }

  function sumarZilnic(zi?: string): SumarZilnic {
    const ziua = zi ?? new Date(ceasValid()).toISOString().slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(ziua)) throw new Error(`Zi invalidă: ${ziua}`);
    // Fail-closed: ziua trebuie să existe calendaristic (round-trip Date.UTC).
    const [an, luna, ziLună] = ziua.split("-").map(Number);
    const d = new Date(Date.UTC(an, luna - 1, ziLună));
    if (d.getUTCFullYear() !== an || d.getUTCMonth() !== luna - 1 || d.getUTCDate() !== ziLună)
      throw new Error(`Zi invalidă: ${ziua}`);
    const s: SumarZilnic = {
      zi: ziua, apeluriCloud: 0, apeluriLocale: 0, bytesCloud: 0, bytesLocali: 0,
      peCategorie: {}, peModel: {}, etichetă: "",
    };
    for (const c of chitanțe) {
      if (!c.la.startsWith(ziua)) continue;
      if (c.fel === "cloud") { s.apeluriCloud++; s.bytesCloud += c.bytes; }
      else { s.apeluriLocale++; s.bytesLocali += c.bytes; }
      for (const cat of c.categorii) {
        if (!s.peCategorie[cat]) s.peCategorie[cat] = { apeluri: 0, bytes: 0 };
        const e = s.peCategorie[cat];
        e.apeluri++; e.bytes += c.bytes;
      }
      if (!s.peModel[c.model]) s.peModel[c.model] = { apeluri: 0, bytes: 0 };
      const m = s.peModel[c.model];
      m.apeluri++; m.bytes += c.bytes;
    }
    s.etichetă = s.apeluriCloud === 0
      ? "n-a plecat nimic azi"
      : `${s.apeluriCloud} apeluri cloud (${s.bytesCloud} bytes), ${s.apeluriLocale} locale`;
    return s;
  }

  return {
    înregistrează,
    listă: () => chitanțe.map((c) => ({ ...c, categorii: [...c.categorii] })),
    sumarZilnic,
    curățăExpirate() {
      const t = ceasValid();
      const înainte = chitanțe.length;
      for (let i = chitanțe.length - 1; i >= 0; i--)
        if (Date.parse(chitanțe[i].expirăLa) <= t) chitanțe.splice(i, 1);
      return înainte - chitanțe.length;
    },
  };
}
