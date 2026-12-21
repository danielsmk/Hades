/**
 * Update din aplicație (felia A, lot v0.9) — partea CORE.
 *
 * Sursa adevărului: directorul de release-uri (implicit `data/releases/`,
 * suprascribil prin MEOW_RELEASES_DIR, ex. ~/hades-app/releases/ pe PC).
 * Acolo stau APK-urile candidate (puse de build/deploy) și `manifest.json`,
 * scris DOAR de core, după aprobarea cu digest a publicării — niciodată
 * automat, niciodată tăcut.
 *
 * Reguli de securitate, fără tăieri:
 * - manifestul + APK-ul se servesc doar autentificat (server.ts: 401 fără token);
 * - la fiecare servire fișierul e recitit și hash-ul SHA-256 reverificat
 *   contra manifestului; mismatch/lipsă = refuz, zero octeți serviți;
 * - octeții serviți sunt exact bufferul verificat (fără TOCTOU verify→serve);
 * - downgrade refuzat: versionCode nou trebuie > cel publicat (verificat la
 *   propunere ȘI la execuția aprobării, contra ordinii de aprobare);
 * - numele fișierului e basename `.apk` validat, fără ieșire din director.
 */
import { createHash } from "node:crypto";
import {
  existsSync, lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync,
} from "node:fs";
import { join, resolve, sep } from "node:path";

export const MAX_APK_BYTES = 512 * 1024 * 1024;
export const UPDATE_APK_URL = "/update/apk";

export interface PublishedUpdate {
  version: string;
  versionCode: number;
  /** Basename în directorul de release-uri (nu pleacă în manifestul servit). */
  file: string;
  sha256: string;
  size: number;
  changelog: string;
  published_at: string;
}

export interface ApkCandidate {
  file: string;
  sha256: string;
  size: number;
  bytes: Uint8Array;
}

/** Eroare de update cu cod stabil pentru app + status HTTP. */
export class UpdateError extends Error {
  code: string;
  http: number;
  constructor(code: string, http: number, message: string) {
    super(message);
    this.code = code;
    this.http = http;
  }
}

const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9.\-+]{0,31}$/;
const FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.apk$/i;

export function sha256Bytes(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export interface PublishInput {
  version: string;
  versionCode: number;
  changelog: string;
  file: string;
}

/** Validează + normalizează cererea de publicare; aruncă UpdateError 400. */
export function validatePublishInput(input: {
  version?: unknown; versionCode?: unknown; changelog?: unknown; file?: unknown;
}): PublishInput {
  const version = typeof input.version === "string" ? input.version.trim() : "";
  if (!VERSION_RE.test(version)) {
    throw new UpdateError("VALIDATION", 400,
      "version obligatoriu, format [A-Za-z0-9][A-Za-z0-9.+-]*, max 32 caractere");
  }
  const versionCode = input.versionCode;
  if (typeof versionCode !== "number" || !Number.isInteger(versionCode) || versionCode < 1) {
    throw new UpdateError("VALIDATION", 400, "versionCode obligatoriu, întreg >= 1");
  }
  const changelog = input.changelog === undefined || input.changelog === null
    ? "" : String(input.changelog);
  if (changelog.length > 4000) {
    throw new UpdateError("VALIDATION", 400, "changelog max 4000 caractere");
  }
  const file = input.file === undefined || input.file === null || input.file === ""
    ? `hades-${version}.apk` : String(input.file);
  if (!FILE_RE.test(file) || file.includes("..")) {
    throw new UpdateError("VALIDATION", 400,
      "file trebuie să fie basename .apk fără căi (ex. hades-0.9.0.apk)");
  }
  return { version, versionCode, changelog, file };
}

function validateManifest(raw: unknown): PublishedUpdate {
  const m = raw as Partial<PublishedUpdate> | null;
  const bad = () => new UpdateError("MANIFEST_CORRUPT", 500,
    "manifest.json de release e corupt sau incomplet; nimic servit");
  if (!m || typeof m !== "object") throw bad();
  if (typeof m.version !== "string" || !VERSION_RE.test(m.version)) throw bad();
  if (typeof m.versionCode !== "number" || !Number.isInteger(m.versionCode)
      || m.versionCode < 1) throw bad();
  if (typeof m.file !== "string" || !FILE_RE.test(m.file) || m.file.includes("..")) throw bad();
  if (!isValidSha256Hex(m.sha256)) throw bad();
  if (typeof m.size !== "number" || !Number.isInteger(m.size) || m.size < 1) throw bad();
  if (typeof m.changelog !== "string") throw bad();
  if (typeof m.published_at !== "string" || Number.isNaN(Date.parse(m.published_at))) throw bad();
  return {
    version: m.version, versionCode: m.versionCode, file: m.file,
    sha256: m.sha256, size: m.size, changelog: m.changelog,
    published_at: m.published_at,
  };
}

export class UpdateStore {
  readonly dir: string;

  constructor(releasesDir: string) {
    this.dir = resolve(releasesDir);
    mkdirSync(this.dir, { recursive: true });
  }

  private manifestPath(): string {
    return join(this.dir, "manifest.json");
  }

  private apkPath(file: string): string {
    const p = resolve(join(this.dir, file));
    if (!p.startsWith(this.dir + sep)) {
      throw new UpdateError("VALIDATION", 400, "file iese din directorul de release-uri");
    }
    return p;
  }

  /**
   * Manifestul publicat, sau null dacă nimic nu e publicat încă.
   * Prezent dar corupt = UpdateError MANIFEST_CORRUPT (fail-closed:
   * fără bază de downgrade verificabilă nu se publică și nu se servește).
   */
  published(): PublishedUpdate | null {
    if (!existsSync(this.manifestPath())) return null;
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(this.manifestPath(), "utf8"));
    } catch {
      throw new UpdateError("MANIFEST_CORRUPT", 500,
        "manifest.json de release nu e JSON valid; nimic servit");
    }
    return validateManifest(raw);
  }

  /** Citește un APK candidat din director + hash-ul calculat din fișier. */
  readCandidate(file: string): ApkCandidate {
    if (!FILE_RE.test(file) || file.includes("..")) {
      throw new UpdateError("VALIDATION", 400, "file trebuie să fie basename .apk fără căi");
    }
    const path = this.apkPath(file);
    let st: ReturnType<typeof lstatSync>;
    try { st = lstatSync(path); }
    catch {
      throw new UpdateError("APK_NOT_FOUND", 404,
        `APK-ul ${file} nu există în directorul de release-uri`);
    }
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new UpdateError("APK_NOT_FOUND", 404,
        `APK-ul ${file} nu este fișier regulat (symlink refuzat)`);
    }
    const size = (st as unknown as { size: number }).size;
    if (size < 1) throw new UpdateError("VALIDATION", 400, `APK-ul ${file} e gol`);
    if (size > MAX_APK_BYTES) {
      throw new UpdateError("APK_TOO_LARGE", 413,
        `APK-ul ${file} depășește limita de ${MAX_APK_BYTES} bytes`);
    }
    const bytes = readFileSync(path);
    return { file, sha256: sha256Bytes(bytes), size: bytes.length, bytes };
  }

  /**
   * Manifestul publicat cu fișierul reverificat (hash + mărime) la servire.
   * Întoarce exact bufferul verificat: ce s-a hash-uit e ce se servește.
   */
  verified(): { manifest: PublishedUpdate; bytes: Uint8Array } {
    const manifest = this.published();
    if (!manifest) {
      throw new UpdateError("NO_UPDATE_PUBLISHED", 404,
        "niciun update publicat încă");
    }
    const path = this.apkPath(manifest.file);
    let st: ReturnType<typeof lstatSync>;
    try { st = lstatSync(path); }
    catch {
      throw new UpdateError("APK_MISSING", 500,
        `APK-ul publicat ${manifest.file} lipsește de pe disc; nimic servit`);
    }
    if (st.isSymbolicLink() || !st.isFile()) {
      throw new UpdateError("APK_MISSING", 500,
        `APK-ul publicat ${manifest.file} nu este fișier regulat (symlink refuzat); nimic servit`);
    }
    const bytes = readFileSync(path);
    if (bytes.length !== manifest.size || sha256Bytes(bytes) !== manifest.sha256) {
      throw new UpdateError("APK_HASH_MISMATCH", 500,
        "fișierul APK de pe disc nu corespunde hash-ului din manifest; nimic servit");
    }
    return { manifest, bytes };
  }

  /**
   * Scrie manifestul publicat atomic (tmp + rename). Doar după aprobare.
   * Fail-closed față de manifestul publicat existent: versionCode mai mic,
   * sau egal cu version/sha256 diferite = UpdateError DOWNGRADE 409 (vechiul
   * manifest rămâne neatins). Identic semantic = idempotent, mai mare = ok.
   */
  writeManifest(manifest: PublishedUpdate): void {
    // Validăm întâi: manifest invalid = refuz, fără nicio scriere.
    const valid = validateManifest(manifest);
    const prev = this.published();
    if (prev) {
      const sameCode = valid.versionCode === prev.versionCode;
      if (valid.versionCode < prev.versionCode
          || (sameCode && (valid.version !== prev.version
            || valid.sha256 !== prev.sha256))) {
        throw new UpdateError("DOWNGRADE", 409,
          `refuz downgrade: publicat ${prev.version} (${prev.versionCode}), cerut ${valid.version} (${valid.versionCode})`);
      }
    }
    mkdirSync(this.dir, { recursive: true });
    const tmp = this.manifestPath() + ".tmp";
    writeFileSync(tmp, JSON.stringify(valid, null, 1) + "\n");
    renameSync(tmp, this.manifestPath());
  }
}
/** True doar pentru sha256 hex lowercase complet (64 caractere). */
export function isValidSha256Hex(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{64}$/.test(value);
}
