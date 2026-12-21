/**
 * file_edit prin poartă — modul pur/testabil, neintegrat încă în core.ts
 * (integrarea o face coordonatorul). Reutilizează tiparul sandbox M3 din
 * core.ts, fără a-l slăbi:
 *  - rădăcina sandbox și fiecare componentă de cale sunt deschise pe
 *    descriptori pin-uiți (/proc/self/fd resp. /dev/fd), O_NOFOLLOW;
 *  - symlink (inclusiv componentă de director) și hardlink (nlink > 1)
 *    sunt refuzate;
 *  - scrierea e atomică prin fișier temporar O_EXCL|O_NOFOLLOW + rename
 *    în același director pin-uit, cu păstrarea biților rwx. Ca în core.ts,
 *    NU se face fsync: promisiunea e vizibilitate atomică, nu durabilitate
 *    la crash.
 * Diferențe deliberate, mai stricte decât write_file: rădăcina și
 * directoarele părinte NU se creează (editarea cere un fișier existent),
 * iar execuția e CAS — conținutul actual trebuie să aibă exact hash-ul
 * din propunerea aprobată, reverificat imediat înainte de rename.
 *
 * Flux: proposeEdit() citește și calculează diff+digest fără să scrie;
 * poarta aprobă digestul; executeEdit() aplică doar dacă fișierul e
 * neschimbat față de propunere (altfel refuz, 0 scrieri).
 */
import { createHash, randomUUID } from "node:crypto";
import {
  closeSync, constants as fsConstants, existsSync, fchmodSync, fstatSync,
  lstatSync, openSync, readSync, renameSync, unlinkSync, writeFileSync,
} from "node:fs";
import { isAbsolute, normalize, resolve, sep } from "node:path";

/** Același plafon ca MAX_FILE_BYTES din core.ts (read_file/write_file). */
export const FILE_EDIT_MAX_FILE_BYTES = 64 * 1024;
/** Plafonul diff-ului arătat la aprobare; peste el propunerea e refuzată. */
export const FILE_EDIT_MAX_DIFF_BYTES = 96 * 1024;

export type FileEditErrorCode =
  | "SANDBOX_UNAVAILABLE"
  | "PATH_ESCAPE"
  | "SYMLINK"
  | "HARDLINK"
  | "NOT_REGULAR"
  | "NOT_FOUND"
  | "TOO_LARGE"
  | "DIFF_TOO_LARGE"
  | "NON_UTF8"
  | "OLD_TEXT_EMPTY"
  | "OLD_TEXT_NOT_FOUND"
  | "OLD_TEXT_AMBIGUOUS"
  | "NO_CHANGE"
  | "CHANGED_DURING_READ"
  | "PROPOSAL_INVALID"
  | "CAS_MISMATCH"
  | "POST_WRITE_MISMATCH";

export class FileEditError extends Error {
  readonly code: FileEditErrorCode;
  constructor(code: FileEditErrorCode, message: string) {
    super(message);
    this.name = "FileEditError";
    this.code = code;
  }
}

export interface EditProposal {
  /** Cale relativă canonică în sandbox (componente unite cu "/"). */
  path: string;
  /** Diff unificat lizibil, un singur hunk (editarea e o singură înlocuire). */
  diff: string;
  /** sha256(`${path}\n${oldHash}\n${newHash}`) hex — ce aprobă poarta. */
  digest: string;
  /** sha256 hex al conținutului vechi (bytes exacți). */
  oldHash: string;
  /** sha256 hex al conținutului nou (bytes exacți). */
  newHash: string;
  /** Conținutul nou complet; executeEdit îl reverifică contra newHash. */
  newContent: string;
}

export interface EditResult {
  path: string;
  digest: string;
  oldHash: string;
  newHash: string;
  bytesWritten: number;
}

const sha256Bytes = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const editDigest = (path: string, oldHash: string, newHash: string) =>
  createHash("sha256").update(`${path}\n${oldHash}\n${newHash}`).digest("hex");

function errno(error: unknown): string | null {
  return typeof error === "object" && error !== null && "code" in error
    ? String((error as { code: unknown }).code)
    : null;
}

// ─── Descriptori pin-uiți (tiparul M3 din core.ts) ───

function fdRoot(): string {
  const root = process.platform === "linux" ? "/proc/self/fd" : "/dev/fd";
  if (process.platform === "win32"
    || typeof fsConstants.O_DIRECTORY !== "number"
    || typeof fsConstants.O_NOFOLLOW !== "number"
    || !existsSync(root)) {
    throw new FileEditError("SANDBOX_UNAVAILABLE",
      "BLOCKED: operațiile sandbox cer O_NOFOLLOW și descriptori POSIX; platforma nu le oferă");
  }
  return root;
}

const fdPath = (fd: number) => `${fdRoot()}/${fd}`;
const directoryFlags = () =>
  fsConstants.O_RDONLY | fsConstants.O_DIRECTORY | fsConstants.O_NOFOLLOW;

/**
 * Deschide rădăcina sandbox mergând de la / fără a urma symlink-uri,
 * cu comparație dev/ino în jurul fiecărei deschideri (ca openSandboxRoot
 * din core.ts), dar fără mkdir: rădăcina trebuie să existe deja.
 * Apelantul închide descriptorul returnat.
 */
function openSandboxRoot(sandboxDir: string): number {
  const absolute = resolve(sandboxDir);
  if (absolute === sep) {
    throw new FileEditError("PATH_ESCAPE", "BLOCKED: rădăcina sandbox-ului nu poate fi /");
  }
  let current = openSync(sep, directoryFlags());
  try {
    for (const part of absolute.split(sep).filter(Boolean)) {
      const path = `${fdPath(current)}/${part}`;
      let before: ReturnType<typeof lstatSync>;
      try {
        before = lstatSync(path);
      } catch (error) {
        if (errno(error) === "ENOENT") {
          throw new FileEditError("NOT_FOUND", `BLOCKED: rădăcina sandbox nu există: ${sandboxDir}`);
        }
        throw error;
      }
      if (before.isSymbolicLink()) {
        throw new FileEditError("SYMLINK", "BLOCKED: componentul rădăcinii sandbox este symlink");
      }
      if (!before.isDirectory()) {
        throw new FileEditError("NOT_REGULAR", "BLOCKED: componentul rădăcinii sandbox nu este director");
      }
      const next = openSync(path, directoryFlags());
      let verified = false;
      try {
        const opened = fstatSync(next);
        const after = lstatSync(path);
        if (!opened.isDirectory() || after.isSymbolicLink()
          || before.dev !== after.dev || before.ino !== after.ino
          || opened.dev !== after.dev || opened.ino !== after.ino) {
          throw new FileEditError("CHANGED_DURING_READ",
            "BLOCKED: componentul rădăcinii sandbox s-a schimbat în timpul deschiderii");
        }
        verified = true;
      } finally {
        if (!verified) closeSync(next);
      }
      const previous = current;
      current = next;
      closeSync(previous);
    }
    return current;
  } catch (error) {
    try { closeSync(current); } catch { /* descriptorul poate fi deja închis */ }
    throw error;
  }
}

/** Validează calea relativă; returnează componentele. Refuză evadarea. */
function sandboxParts(rel: string): string[] {
  if (typeof rel !== "string" || !rel || rel.includes("\0")) {
    throw new FileEditError("PATH_ESCAPE", "BLOCKED: cale goală sau invalidă");
  }
  if (isAbsolute(rel)) {
    throw new FileEditError("PATH_ESCAPE", `BLOCKED: cale în afara sandbox-ului: ${rel}`);
  }
  const subpath = normalize(rel);
  if (subpath === "." || subpath === ".." || subpath.startsWith(`..${sep}`) || isAbsolute(subpath)) {
    throw new FileEditError("PATH_ESCAPE", `BLOCKED: cale în afara sandbox-ului: ${rel}`);
  }
  const parts = subpath.split(sep).filter(Boolean);
  if (!parts.length || parts.some((p) => p === "." || p === "..")) {
    throw new FileEditError("PATH_ESCAPE", `BLOCKED: cale în afara sandbox-ului: ${rel}`);
  }
  return parts;
}

/**
 * Coboară din rădăcina pin-uită prin directoarele părinte, O_NOFOLLOW la
 * fiecare pas (fără creare). Apelantul închide descriptorul returnat.
 */
function openParentDir(rootFd: number, parents: string[]): number {
  let current = openSync(`${fdPath(rootFd)}/.`, directoryFlags());
  try {
    for (const part of parents) {
      const path = `${fdPath(current)}/${part}`;
      let next: number;
      try {
        next = openSync(path, directoryFlags());
      } catch (error) {
        const code = errno(error);
        if (code === "ELOOP") {
          throw new FileEditError("SYMLINK", `BLOCKED: componenta de cale este symlink: ${part}`);
        }
        if (code === "ENOENT") {
          throw new FileEditError("NOT_FOUND", `BLOCKED: directorul părinte nu există: ${part}`);
        }
        if (code === "ENOTDIR") {
          // Linux dă ENOTDIR (nu ELOOP) pentru symlink spre director cu
          // O_DIRECTORY|O_NOFOLLOW; clasifică prin lstat pe părintele
          // pin-uit. Deschiderea a fost deja refuzată, lstat doar numește motivul.
          let isLink = false;
          try { isLink = lstatSync(path).isSymbolicLink(); } catch { /* rămâne NOT_REGULAR */ }
          if (isLink) {
            throw new FileEditError("SYMLINK", `BLOCKED: componenta de cale este symlink: ${part}`);
          }
          throw new FileEditError("NOT_REGULAR", `BLOCKED: componenta de cale nu este director: ${part}`);
        }
        throw error;
      }
      const previous = current;
      current = next;
      closeSync(previous);
    }
    return current;
  } catch (error) {
    try { closeSync(current); } catch { /* descriptorul poate fi deja închis */ }
    throw error;
  }
}

interface PinnedFile {
  bytes: Buffer;
  mode: number;
  dev: number;
  ino: number;
}

/**
 * Citește fișierul țintă prin directorul părinte pin-uit: O_NOFOLLOW,
 * fișier regulat, nlink === 1, plafon de mărime verificat pe bytes
 * citiți efectiv (nu doar pe size-ul din stat).
 */
function readPinnedFile(parentFd: number, name: string): PinnedFile {
  let fd: number;
  try {
    fd = openSync(`${fdPath(parentFd)}/${name}`,
      fsConstants.O_RDONLY | fsConstants.O_NONBLOCK | fsConstants.O_NOFOLLOW);
  } catch (error) {
    const code = errno(error);
    if (code === "ELOOP") throw new FileEditError("SYMLINK", "BLOCKED: ținta este symlink");
    if (code === "ENOENT") throw new FileEditError("NOT_FOUND", `BLOCKED: fișierul nu există: ${name}`);
    throw error;
  }
  try {
    const before = fstatSync(fd);
    if (!before.isFile()) throw new FileEditError("NOT_REGULAR", "BLOCKED: ținta nu este fișier regulat");
    if (before.nlink !== 1) throw new FileEditError("HARDLINK", "BLOCKED: fișierul este hardlink");
    if (before.size > FILE_EDIT_MAX_FILE_BYTES) {
      throw new FileEditError("TOO_LARGE",
        `BLOCKED: fișier prea mare pentru editare (>${FILE_EDIT_MAX_FILE_BYTES} bytes)`);
    }
    const chunks: Buffer[] = [];
    let total = 0;
    const buffer = Buffer.alloc(16 * 1024);
    for (;;) {
      const read = readSync(fd, buffer, 0, buffer.length, null);
      if (read === 0) break;
      total += read;
      if (total > FILE_EDIT_MAX_FILE_BYTES) {
        throw new FileEditError("TOO_LARGE",
          `BLOCKED: fișier prea mare pentru editare (>${FILE_EDIT_MAX_FILE_BYTES} bytes)`);
      }
      chunks.push(Buffer.from(buffer.subarray(0, read)));
    }
    const after = fstatSync(fd);
    if (after.nlink !== 1) throw new FileEditError("HARDLINK", "BLOCKED: fișierul este hardlink");
    if (after.size !== total || after.dev !== before.dev || after.ino !== before.ino) {
      throw new FileEditError("CHANGED_DURING_READ",
        "BLOCKED: fișierul s-a schimbat în timpul citirii");
    }
    return { bytes: Buffer.concat(chunks, total), mode: before.mode & 0o777, dev: before.dev, ino: before.ino };
  } finally {
    closeSync(fd);
  }
}

function decodeUtf8(bytes: Buffer): string {
  if (bytes.includes(0)) {
    throw new FileEditError("NON_UTF8", "BLOCKED: fișierul conține NUL (binar), nu se editează ca text");
  }
  const text = bytes.toString("utf8");
  if (!Buffer.from(text, "utf8").equals(bytes)) {
    throw new FileEditError("NON_UTF8", "BLOCKED: fișierul nu este UTF-8 valid");
  }
  return text;
}

// ─── Diff unificat (o singură înlocuire => un singur hunk) ───

function splitLines(content: string): { lines: string[]; trailingNewline: boolean } {
  if (content === "") return { lines: [], trailingNewline: false };
  const trailingNewline = content.endsWith("\n");
  const lines = content.split("\n");
  if (trailingNewline) lines.pop();
  return { lines, trailingNewline };
}

const CONTEXT_LINES = 3;

function unifiedDiff(path: string, oldContent: string, newContent: string): string {
  const oldSplit = splitLines(oldContent);
  const newSplit = splitLines(newContent);
  const oldLines = oldSplit.lines;
  const newLines = newSplit.lines;
  let prefix = 0;
  while (prefix < oldLines.length && prefix < newLines.length
    && oldLines[prefix] === newLines[prefix]) prefix++;
  let suffix = 0;
  while (suffix < oldLines.length - prefix && suffix < newLines.length - prefix
    && oldLines[oldLines.length - 1 - suffix] === newLines[newLines.length - 1 - suffix]) suffix++;
  let oldMid = oldLines.slice(prefix, oldLines.length - suffix);
  let newMid = newLines.slice(prefix, newLines.length - suffix);
  if (!oldMid.length && !newMid.length) {
    // Aceleași linii, conținut diferit: singura diferență posibilă e
    // newline-ul final. Forțează ultima linie în hunk ca să fie vizibilă.
    if (oldLines.length) {
      prefix = oldLines.length - 1;
      suffix = 0;
      oldMid = oldLines.slice(prefix);
      newMid = newLines.slice(prefix);
    }
  }
  const ctxBefore = Math.min(CONTEXT_LINES, prefix);
  const ctxAfter = Math.min(CONTEXT_LINES, suffix);
  const oldStart = prefix - ctxBefore;
  const newStart = prefix - ctxBefore;
  const oldCount = ctxBefore + oldMid.length + ctxAfter;
  const newCount = ctxBefore + newMid.length + ctxAfter;
  const out: string[] = [
    `--- a/${path}`,
    `+++ b/${path}`,
    `@@ -${oldCount ? oldStart + 1 : oldStart},${oldCount} +${newCount ? newStart + 1 : newStart},${newCount} @@`,
  ];
  const pushLine = (mark: string, line: string, isLastOfFile: boolean, trailingNewline: boolean) => {
    out.push(mark + line);
    if (isLastOfFile && !trailingNewline) out.push("\\ No newline at end of file");
  };
  for (let i = oldStart; i < prefix; i++) {
    pushLine(" ", oldLines[i], i === oldLines.length - 1, oldSplit.trailingNewline);
  }
  oldMid.forEach((line, i) => {
    pushLine("-", line, prefix + i === oldLines.length - 1, oldSplit.trailingNewline);
  });
  newMid.forEach((line, i) => {
    pushLine("+", line, prefix + i === newLines.length - 1, newSplit.trailingNewline);
  });
  for (let i = 0; i < ctxAfter; i++) {
    const idx = oldLines.length - suffix + i;
    pushLine(" ", oldLines[idx], idx === oldLines.length - 1, oldSplit.trailingNewline);
  }
  return `${out.join("\n")}\n`;
}

// ─── API ───

/**
 * Propune o editare exactă oldText -> newText. Nu scrie nimic.
 * oldText trebuie să apară exact o dată (aparițiile suprapuse contează
 * separat, deci „aa" în „aaa" e ambiguu). Refuzurile sunt FileEditError
 * cu cod numit.
 */
export function proposeEdit(
  sandboxDir: string,
  path: string,
  oldText: string,
  newText: string,
): EditProposal {
  if (typeof oldText !== "string" || oldText === "") {
    throw new FileEditError("OLD_TEXT_EMPTY", "BLOCKED: oldText gol ar potrivi peste tot");
  }
  if (typeof newText !== "string") {
    throw new FileEditError("PROPOSAL_INVALID", "BLOCKED: newText trebuie să fie text");
  }
  if (newText.includes("\0")) {
    throw new FileEditError("NON_UTF8", "BLOCKED: newText conține NUL (binar), nu se editează ca text");
  }
  if (oldText === newText) {
    throw new FileEditError("NO_CHANGE", "BLOCKED: editare fără schimbare (oldText === newText)");
  }
  const parts = sandboxParts(path);
  const canonicalPath = parts.join("/");
  const rootFd = openSandboxRoot(sandboxDir);
  try {
    const parentFd = openParentDir(rootFd, parts.slice(0, -1));
    try {
      const pinned = readPinnedFile(parentFd, parts[parts.length - 1]);
      const oldContent = decodeUtf8(pinned.bytes);
      let occurrences = 0;
      let firstIndex = -1;
      for (let at = oldContent.indexOf(oldText); at !== -1; at = oldContent.indexOf(oldText, at + 1)) {
        if (firstIndex === -1) firstIndex = at;
        occurrences++;
        if (occurrences > 1) break;
      }
      if (occurrences === 0) {
        throw new FileEditError("OLD_TEXT_NOT_FOUND", "BLOCKED: oldText nu există în fișier");
      }
      if (occurrences > 1) {
        throw new FileEditError("OLD_TEXT_AMBIGUOUS",
          "BLOCKED: oldText apare de mai multe ori; editarea ar fi ambiguă");
      }
      const newContent = oldContent.slice(0, firstIndex) + newText
        + oldContent.slice(firstIndex + oldText.length);
      const newBytes = Buffer.from(newContent, "utf8");
      if (newBytes.length > FILE_EDIT_MAX_FILE_BYTES) {
        throw new FileEditError("TOO_LARGE",
          `BLOCKED: conținutul nou depășește plafonul (>${FILE_EDIT_MAX_FILE_BYTES} bytes)`);
      }
      const diff = unifiedDiff(canonicalPath, oldContent, newContent);
      if (Buffer.byteLength(diff, "utf8") > FILE_EDIT_MAX_DIFF_BYTES) {
        throw new FileEditError("DIFF_TOO_LARGE",
          `BLOCKED: diff prea mare pentru aprobare (>${FILE_EDIT_MAX_DIFF_BYTES} bytes)`);
      }
      const oldHash = sha256Bytes(pinned.bytes);
      const newHash = sha256Bytes(newBytes);
      return {
        path: canonicalPath,
        diff,
        digest: editDigest(canonicalPath, oldHash, newHash),
        oldHash,
        newHash,
        newContent,
      };
    } finally {
      closeSync(parentFd);
    }
  } finally {
    closeSync(rootFd);
  }
}

const HEX64 = /^[0-9a-f]{64}$/;

/**
 * Aplică o propunere aprobată, CAS: dacă hash-ul actual al fișierului nu
 * mai e oldHash, refuză fără nicio scriere. Propunerea însăși e
 * reverificată (digest + newHash contra newContent) înainte de orice
 * acces la disc, ca o propunere alterată după aprobare să nu treacă.
 */
export function executeEdit(sandboxDir: string, proposal: EditProposal): EditResult {
  if (!proposal || typeof proposal !== "object"
    || typeof proposal.path !== "string"
    || typeof proposal.newContent !== "string"
    || !HEX64.test(proposal.oldHash ?? "")
    || !HEX64.test(proposal.newHash ?? "")
    || !HEX64.test(proposal.digest ?? "")) {
    throw new FileEditError("PROPOSAL_INVALID", "BLOCKED: propunere malformată");
  }
  if (proposal.newContent.includes("\0")) {
    throw new FileEditError("NON_UTF8", "BLOCKED: newContent conține NUL (binar), nu se editează ca text");
  }
  const parts = sandboxParts(proposal.path);
  const canonicalPath = parts.join("/");
  const newBytes = Buffer.from(proposal.newContent, "utf8");
  if (newBytes.length > FILE_EDIT_MAX_FILE_BYTES) {
    throw new FileEditError("TOO_LARGE",
      `BLOCKED: conținutul nou depășește plafonul (>${FILE_EDIT_MAX_FILE_BYTES} bytes)`);
  }
  if (canonicalPath !== proposal.path
    || sha256Bytes(newBytes) !== proposal.newHash
    || editDigest(proposal.path, proposal.oldHash, proposal.newHash) !== proposal.digest) {
    throw new FileEditError("PROPOSAL_INVALID",
      "BLOCKED: propunerea nu corespunde digestului aprobat");
  }

  const rootFd = openSandboxRoot(sandboxDir);
  try {
    const parentFd = openParentDir(rootFd, parts.slice(0, -1));
    try {
      const name = parts[parts.length - 1];
      const current = readPinnedFile(parentFd, name);
      if (sha256Bytes(current.bytes) !== proposal.oldHash) {
        throw new FileEditError("CAS_MISMATCH",
          "BLOCKED: fișierul s-a schimbat după propunere; aprobarea veche nu se aplică");
      }
      writeAtomically(parentFd, name, newBytes, current, proposal.oldHash);
      const after = readPinnedFile(parentFd, name);
      if (sha256Bytes(after.bytes) !== proposal.newHash) {
        throw new FileEditError("POST_WRITE_MISMATCH",
          "BLOCKED: hash-ul de după scriere nu corespunde propunerii");
      }
      return {
        path: proposal.path,
        digest: proposal.digest,
        oldHash: proposal.oldHash,
        newHash: proposal.newHash,
        bytesWritten: newBytes.length,
      };
    } finally {
      closeSync(parentFd);
    }
  } finally {
    closeSync(rootFd);
  }
}

/**
 * Scriere atomică în directorul părinte pin-uit (tiparul writeSandboxFile
 * din core.ts): temp O_EXCL|O_NOFOLLOW 0o600, mod păstrat, close înainte
 * de rename, fără fsync. În plus față de core.ts, chiar înainte de rename
 * ținta e recitită pin-uit și hash-ul ei trebuie să fie încă oldHash —
 * fereastra TOCTOU rămasă e doar între această reverificare și rename.
 */
function writeAtomically(
  parentFd: number,
  name: string,
  newBytes: Buffer,
  expected: PinnedFile,
  oldHash: string,
): void {
  const target = `${fdPath(parentFd)}/${name}`;
  const temporary = `${fdPath(parentFd)}/.hades-edit-${randomUUID()}.tmp`;
  let fd: number | null = null;
  try {
    fd = openSync(temporary,
      fsConstants.O_WRONLY | fsConstants.O_CREAT | fsConstants.O_EXCL | fsConstants.O_NOFOLLOW,
      0o600);
    const tempFile = fstatSync(fd);
    if (!tempFile.isFile() || tempFile.nlink !== 1) {
      throw new FileEditError("HARDLINK", "BLOCKED: fișierul temporar nu este privat");
    }
    writeFileSync(fd, newBytes);
    fchmodSync(fd, expected.mode);
    const tempFd = fd;
    fd = null;
    closeSync(tempFd);

    const existing = lstatSync(target);
    if (existing.isSymbolicLink()) throw new FileEditError("SYMLINK", "BLOCKED: ținta este symlink");
    if (!existing.isFile()) throw new FileEditError("NOT_REGULAR", "BLOCKED: ținta nu este fișier regulat");
    if (existing.nlink !== 1) throw new FileEditError("HARDLINK", "BLOCKED: ținta este hardlink");
    if (existing.dev !== expected.dev || existing.ino !== expected.ino) {
      throw new FileEditError("CAS_MISMATCH",
        "BLOCKED: fișierul a fost înlocuit după propunere; aprobarea veche nu se aplică");
    }
    const rechecked = readPinnedFile(parentFd, name);
    if (sha256Bytes(rechecked.bytes) !== oldHash) {
      throw new FileEditError("CAS_MISMATCH",
        "BLOCKED: fișierul s-a schimbat după propunere; aprobarea veche nu se aplică");
    }
    renameSync(temporary, target);
  } catch (error) {
    if (fd !== null) { try { closeSync(fd); } catch { /* descriptorul poate fi deja închis */ } }
    try { unlinkSync(temporary); } catch { /* nu s-a creat sau a fost deja redenumit */ }
    throw error;
  }
}
