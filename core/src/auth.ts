/**
 * Auth per device (optimizarea 1 Hades↔pi): token aleator per device,
 * stocat DOAR ca hash SHA-256 în data/devices.json (0600). Pairing cu cod
 * one-time de 8 cifre în data/pairing-code.txt (0600, doar codul, pentru
 * Lord) + metadata în data/pairing-meta.json (0600): expires_at (TTL
 * 5 minute), attempts, scope/perms alese de OWNER la generarea codului.
 * Solicitantul NU își alege privilegiile: POST /pair ignoră scope/perms
 * din body. După 5 încercări greșite codul e invalidat și pairing-ul se
 * blochează 15 minute (429) sau până owner-ul regenerează codul prin ruta
 * autentificată — NU rotim automat la cod nou, altfel atacatorul ar primi
 * încercări proaspete la nesfârșit; rotația e acțiunea owner-ului.
 * La boot fără niciun device activ, codul implicit e local cu toate
 * permisiunile (primul device al lui Lord); codurile legacy fără metadata
 * (fără TTL dovedibil) se rotesc la boot. Scope-ul tokenului
 * ("local" | "cloud") e singura sursă pentru caller.
 */
import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import {
  chmodSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync,
} from "node:fs";
import { join } from "node:path";

export type DeviceScope = "local" | "cloud";
/**
 * Permisiuni per device: MemoryHub read / propose / approve separate, plus
 * mission/admin și mâini granulare (hands.read = citește ecranul raportat,
 * hands.propose = propune acțiune pe device, hands.execute = device-ul
 * țintă care raportează ecranul, ia acțiunile pending și ACK-uiește).
 * Mâinile sunt local-only: un token cloud nu le primește niciodată, nici
 * implicit, nici cerute explicit (sanitizePerms le taie pentru cloud).
 */
export type DevicePerm =
  | "read" | "propose" | "approve" | "mission" | "admin"
  | "hands.read" | "hands.propose" | "hands.execute";
export const ALL_PERMS: DevicePerm[] = [
  "read", "propose", "approve", "mission", "admin",
  "hands.read", "hands.propose", "hands.execute",
];
export const HANDS_PERMS: DevicePerm[] = ["hands.read", "hands.propose", "hands.execute"];
/** Setul complet dinaintea permisiunilor hands.* (pentru migrarea la load). */
const LEGACY_ALL_PERMS: DevicePerm[] = ["read", "propose", "approve", "mission", "admin"];
export function defaultPerms(scope: DeviceScope): DevicePerm[] {
  return scope === "local" ? [...ALL_PERMS] : ["read", "propose"];
}
export function sanitizePerms(input: unknown, scope: DeviceScope): DevicePerm[] {
  if (!Array.isArray(input)) return defaultPerms(scope);
  const perms = ALL_PERMS.filter((p) => input.includes(p)
    && !(scope === "cloud" && HANDS_PERMS.includes(p)));
  return perms.length ? perms : ["read"];
}

export interface Device {
  id: string;
  name: string;
  scope: DeviceScope;
  perms: DevicePerm[];
  created_at: string;
  last_seen: string | null;
  revoked: boolean;
}

interface StoredDevice extends Device {
  token_hash: string;
}

export const PAIRING_TTL_MS = 5 * 60_000;
export const PAIRING_MAX_ATTEMPTS = 5;
export const PAIRING_LOCK_MS = 15 * 60_000;

export interface PairingMeta {
  version: 1;
  created_at: string;
  expires_at: string;
  attempts: number;
  scope: DeviceScope;
  perms: DevicePerm[];
  locked_until: string | null;
}

export type PairResult =
  | { ok: true; device_id: string; token: string; scope: DeviceScope; perms: DevicePerm[] }
  | { ok: false; error: string; status: number; retry_after_seconds?: number };

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const nowIso = () => new Date().toISOString();
const hex = (bytes: Uint8Array) =>
  [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export class DeviceStore {
  private devicesPath: string;
  private seenPath: string;
  private pairingPath: string;
  private pairingMetaPath: string;
  private devices: StoredDevice[] = [];
  private devicesMtime = 0;
  private nowFn: () => number;

  constructor(dataDir: string, opts?: { now?: () => number }) {
    mkdirSync(dataDir, { recursive: true });
    this.devicesPath = join(dataDir, "devices.json");
    this.seenPath = join(dataDir, "devices-seen.json");
    this.pairingPath = join(dataDir, "pairing-code.txt");
    this.pairingMetaPath = join(dataDir, "pairing-meta.json");
    this.nowFn = opts?.now ?? Date.now;
    this.load();
    // La boot, fără niciun device activ, Lord are nevoie de un cod de
    // pairing: implicit local cu permisiuni de owner (primul lui device).
    // Cod valid neexpirat (restart în TTL) rămâne — inclusiv contorul de
    // încercări. Lock activ rămâne lock și după restart (contor persistent;
    // ieșirea e așteptarea sau CLI-ul admin-device local). Cod expirat,
    // legacy fără metadata sau absent → cod proaspăt în fișier.
    if (!this.devices.some((d) => !d.revoked)) {
      const now = this.nowFn();
      const meta = this.readPairingMeta();
      const locked = !!meta?.locked_until && Date.parse(meta.locked_until) > now;
      const valid = existsSync(this.pairingPath) && !!meta && !locked
        && Date.parse(meta.expires_at) > now;
      if (!valid && !locked) this.writePairingCode("local", ALL_PERMS, now);
    }
  }

  private load(): void {
    if (!existsSync(this.devicesPath)) return;
    try { this.devicesMtime = statSync(this.devicesPath).mtimeMs; } catch { /* ignore */ }
    try {
      const parsed = JSON.parse(readFileSync(this.devicesPath, "utf8")) as
        { devices?: StoredDevice[] } | StoredDevice[];
      const list = Array.isArray(parsed) ? parsed : parsed?.devices;
      const valid = (Array.isArray(list) ? list : []).filter((d): d is StoredDevice =>
        !!d && typeof d === "object" && !Array.isArray(d)
        && typeof d.id === "string" && d.id !== ""
        && typeof d.token_hash === "string" && d.token_hash !== ""
        && (d.scope === "local" || d.scope === "cloud"));
      this.devices = valid.map((d) => {
        const perms = sanitizePerms(d.perms, d.scope);
        // Migrare hands.*: un device local care avea deja setul complet vechi
        // (inclusiv approve+admin) primește și mâinile — altfel telefonul
        // deja împerecheat ar pierde screen/pending/ACK la upgrade și ar
        // cere re-pairing. Device-urile locale parțiale (ex. read-only)
        // NU primesc nimic în plus; cloud nu primește hands.* niciodată.
        if (d.scope === "local" && LEGACY_ALL_PERMS.every((p) => perms.includes(p))) {
          for (const p of HANDS_PERMS) if (!perms.includes(p)) perms.push(p);
        }
        return { ...d, perms };
      });
    } catch {
      this.devices = [];
    }
    this.applySeen();
  }

  /** Suprapune last_seen din devices-seen.json (corupt/absent → ignorat). */
  private applySeen(): void {
    try {
      const seen = JSON.parse(readFileSync(this.seenPath, "utf8")) as { seen?: Record<string, unknown> };
      const map = seen?.seen;
      if (!map || typeof map !== "object" || Array.isArray(map)) return;
      for (const d of this.devices) {
        const v = map[d.id];
        if (typeof v === "string" && Number.isFinite(Date.parse(v))) d.last_seen = v;
      }
    } catch { /* absent sau corupt: ignorat */ }
  }

  private save(): void {
    const tmp = this.devicesPath + ".tmp";
    writeFileSync(tmp, JSON.stringify({ version: 1, devices: this.devices }, null, 1), { mode: 0o600 });
    renameSync(tmp, this.devicesPath);
    chmodSync(this.devicesPath, 0o600);
  }

  private saveSeen(): void {
    const seen: Record<string, string> = {};
    for (const d of this.devices) if (d.last_seen) seen[d.id] = d.last_seen;
    const tmp = this.seenPath + ".tmp";
    writeFileSync(tmp, JSON.stringify({ version: 1, seen }, null, 1), { mode: 0o600 });
    renameSync(tmp, this.seenPath);
    chmodSync(this.seenPath, 0o600);
  }

  private writePairingMeta(meta: PairingMeta): void {
    const tmp = this.pairingMetaPath + ".tmp";
    writeFileSync(tmp, JSON.stringify(meta, null, 1), { mode: 0o600 });
    renameSync(tmp, this.pairingMetaPath);
    chmodSync(this.pairingMetaPath, 0o600);
  }

  /** Metadata validată sau null (absentă/coruptă/legacy fără TTL). */
  private readPairingMeta(): PairingMeta | null {
    try {
      const m = JSON.parse(readFileSync(this.pairingMetaPath, "utf8")) as Partial<PairingMeta>;
      const scope: DeviceScope = m.scope === "cloud" ? "cloud" : "local";
      if (typeof m.expires_at !== "string" || !Number.isFinite(Date.parse(m.expires_at))) return null;
      return {
        version: 1,
        created_at: typeof m.created_at === "string" ? m.created_at : nowIso(),
        expires_at: m.expires_at,
        attempts: Number.isInteger(m.attempts) && (m.attempts as number) >= 0
          ? (m.attempts as number) : 0,
        scope,
        perms: sanitizePerms(m.perms, scope),
        locked_until: typeof m.locked_until === "string"
          && Number.isFinite(Date.parse(m.locked_until)) ? m.locked_until : null,
      };
    } catch {
      return null;
    }
  }

  private clearPairing(): void {
    for (const p of [this.pairingPath, this.pairingMetaPath]) {
      try { unlinkSync(p); } catch { /* deja absent */ }
    }
  }

  private writePairingCode(scope: DeviceScope, perms: DevicePerm[], now: number): string {
    const n = randomBytes(4);
    const num = ((n[0]! << 24) | (n[1]! << 16) | (n[2]! << 8) | n[3]!) >>> 0;
    const code = String(num % 100_000_000).padStart(8, "0");
    // Metadata întâi, codul după: un crash între ele lasă metadata fără cod
    // (inofensiv), nu cod fără TTL/contor.
    this.writePairingMeta({
      version: 1,
      created_at: new Date(now).toISOString(),
      expires_at: new Date(now + PAIRING_TTL_MS).toISOString(),
      attempts: 0, scope, perms: sanitizePerms(perms, scope), locked_until: null,
    });
    writeFileSync(this.pairingPath, code + "\n", { mode: 0o600 });
    chmodSync(this.pairingPath, 0o600);
    return code;
  }

  /**
   * Regenerează codul de pairing (device nou), cu scope/perms alese de
   * owner. Apelat doar din ruta autentificată admin+local (sau boot).
   * Fără argumente: local cu toate permisiunile — acțiunea e a owner-ului
   * autentificat; pentru device restrâns owner-ul specifică explicit
   * scope/perms. Regenerarea deblochează lock-ul și resetează contorul.
   */
  regeneratePairingCode(scope?: string, perms?: unknown, nowMs?: number): string {
    const s: DeviceScope = scope === "cloud" ? "cloud" : "local";
    return this.writePairingCode(s, sanitizePerms(perms, s), nowMs ?? this.nowFn());
  }

  /** Metadata curentă (fără cod), pentru răspunsul către owner. */
  pairingMeta(): PairingMeta | null {
    return this.readPairingMeta();
  }

  pairingPending(nowMs?: number): boolean {
    const meta = this.readPairingMeta();
    const now = nowMs ?? this.nowFn();
    return existsSync(this.pairingPath) && !!meta
      && Date.parse(meta.expires_at) > now
      && !(meta.locked_until && Date.parse(meta.locked_until) > now);
  }

  /**
   * Consumă codul one-time și emite un token nou, cu scope/perms EXCLUSIV
   * din metadata setată de owner la generare. Tokenul brut se întoarce o
   * singură dată, aici; pe disc rămâne doar hash-ul.
   */
  pair(code: string, name?: string, opts?: { now?: number }): PairResult {
    const now = opts?.now ?? this.nowFn();
    const meta = this.readPairingMeta();
    const lockedUntil = meta?.locked_until ? Date.parse(meta.locked_until) : 0;
    if (lockedUntil > now) {
      return {
        ok: false, status: 429,
        error: "pairing blocat după încercări greșite; owner-ul regenerează codul sau așteaptă deblocarea",
        retry_after_seconds: Math.ceil((lockedUntil - now) / 1000),
      };
    }
    if (lockedUntil) {
      // Lock-ul a expirat, dar codul invalidat rămâne mort: fără cod activ
      // până owner-ul regenerează. Nicio rotație declanșată neautentificat.
      this.clearPairing();
      return { ok: false, status: 401, error: "niciun cod de pairing activ; owner-ul trebuie să genereze unul nou" };
    }
    if (!existsSync(this.pairingPath)) {
      if (meta) this.clearPairing();
      return { ok: false, status: 401, error: "niciun cod de pairing activ" };
    }
    if (!meta) {
      // Cod legacy/corupt fără TTL dovedibil: invalidat, nu acceptat.
      this.clearPairing();
      return { ok: false, status: 401, error: "cod de pairing invalid; owner-ul trebuie să genereze unul nou" };
    }
    if (now >= Date.parse(meta.expires_at)) {
      this.clearPairing(); // expirat: refuz + ștergere, fără rotație automată
      return { ok: false, status: 401, error: "cod de pairing expirat; owner-ul trebuie să genereze unul nou" };
    }
    const expected = readFileSync(this.pairingPath, "utf8").trim();
    if (!code?.trim() || !safeEqual(code.trim(), expected)) {
      if (code?.trim()) {
        meta.attempts += 1;
        if (meta.attempts >= PAIRING_MAX_ATTEMPTS) {
          meta.locked_until = new Date(now + PAIRING_LOCK_MS).toISOString();
          this.writePairingMeta(meta); // lock persistent întâi…
          try { unlinkSync(this.pairingPath); } catch { /* …apoi codul moare */ }
          return {
            ok: false, status: 429,
            error: "prea multe încercări greșite; codul a fost invalidat și pairing-ul e blocat 15 minute sau până owner-ul regenerează codul",
            retry_after_seconds: Math.ceil(PAIRING_LOCK_MS / 1000),
          };
        }
        this.writePairingMeta(meta);
      }
      return { ok: false, status: 401, error: "cod de pairing greșit" };
    }
    const token = "hades_" + hex(randomBytes(32));
    const device: StoredDevice = {
      id: randomUUID().slice(0, 8),
      name: (name ?? "device").slice(0, 64) || "device",
      scope: meta.scope,
      perms: meta.perms,
      token_hash: sha256(token),
      created_at: nowIso(),
      last_seen: null,
      revoked: false,
    };
    this.load();
    this.devices.push(device);
    this.save();
    this.clearPairing(); // one-time: consumat, cu tot cu metadata
    return { ok: true, device_id: device.id, token, scope: device.scope, perms: device.perms };
  }

  /**
   * Creează device direct (doar pentru CLI-ul admin rulat local pe PC,
   * unde accesul la filesystem = autoritatea lui Lord). Tokenul brut se
   * întoarce o dată; pe disc rămâne hash-ul.
   */
  createDevice(name: string, scope: DeviceScope, perms?: unknown):
    { device_id: string; token: string } {
    const token = "hades_" + hex(randomBytes(32));
    const device: StoredDevice = {
      id: randomUUID().slice(0, 8),
      name: name.slice(0, 64) || "device",
      scope, perms: sanitizePerms(perms, scope),
      token_hash: sha256(token),
      created_at: nowIso(), last_seen: null, revoked: false,
    };
    this.load();
    this.devices.push(device);
    this.save();
    return { device_id: device.id, token };
  }

  /** Token → device activ, sau null. Actualizează last_seen cel mult 1/min. */
  authenticate(token: string | null | undefined): Device | null {
    if (!token) return null;
    // Reload dacă fișierul s-a schimbat pe disc (device creat local prin CLI admin).
    try {
      const m = statSync(this.devicesPath).mtimeMs;
      if (m !== this.devicesMtime) this.load();
    } catch { /* fișier absent */ }
    const hash = sha256(token);
    const device = this.devices.find((d) => !d.revoked && safeEqual(d.token_hash, hash));
    if (!device) return null;
    const last = device.last_seen ? Date.parse(device.last_seen) : 0;
    if (Date.now() - last > 60_000) {
      device.last_seen = nowIso();
      this.saveSeen();
    }
    const { token_hash: _h, ...pub } = device;
    return pub;
  }

  /** Rotație: token nou pentru device, cel vechi moare imediat. */
  rotate(deviceId: string): { ok: true; device_id: string; token: string } | { ok: false; error: string } {
    this.load(); // stare proaspătă: nu resurecta revocări/rotații din alte instanțe
    const device = this.devices.find((d) => d.id === deviceId && !d.revoked);
    if (!device) return { ok: false, error: "device inexistent sau revocat" };
    const token = "hades_" + hex(randomBytes(32));
    device.token_hash = sha256(token);
    this.save();
    return { ok: true, device_id: device.id, token };
  }

  revoke(deviceId: string): boolean {
    this.load(); // stare proaspătă: nu resurecta revocări din alte instanțe
    const device = this.devices.find((d) => d.id === deviceId);
    if (!device || device.revoked) return false;
    device.revoked = true;
    this.save();
    return true;
  }

  /** Lista publică: fără token, fără hash. */
  list(): Device[] {
    return this.devices.map(({ token_hash: _h, ...pub }) => pub);
  }

  activeCount(): number {
    return this.devices.filter((d) => !d.revoked).length;
  }
}

/** Extrage tokenul din X-Hades-Token, Authorization: Bearer sau cookie-ul
 * de sesiune desktop (HttpOnly — renderer-ul nu-l poate citi). */
export function tokenFromRequest(req: Request): string | null {
  const header = req.headers.get("x-hades-token");
  if (header) return header.trim();
  const auth = req.headers.get("authorization");
  if (auth && /^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, "").trim();
  const cookie = req.headers.get("cookie") ?? "";
  const m = cookie.match(/(?:^|;\s*)hades_session=([^;]+)/);
  if (!m) return null;
  try { return decodeURIComponent(m[1]!).trim(); } catch { return null; }
}
/** True dacă autentificarea vine doar din cookie (suprafață browser):
 * mutațiile cer atunci header-ul x-hades-client (CSRF peste SameSite). */
export function cookieOnlyAuth(req: Request): boolean {
  return !req.headers.get("x-hades-token") && !req.headers.get("authorization")
    && /(?:^|;\s*)hades_session=/.test(req.headers.get("cookie") ?? "");
}
/** Type-guard pentru permisiuni device (fail-closed pe valori necunoscute). */
export function isDevicePerm(value: unknown): value is DevicePerm {
  return typeof value === "string" && (ALL_PERMS as string[]).includes(value);
}
