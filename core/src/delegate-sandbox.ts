/**
 * Confinare OS pentru delegarea la pi (fix Gimi 6).
 *
 * pi rulează sub bubblewrap (bwrap), niciodată nesandboxat: dacă bwrap
 * lipsește sau proba de sandbox eșuează, delegarea e REFUZATĂ — nu există
 * fallback tăcut la execuție liberă.
 *
 * Ce vede procesul, prin construcție:
 * - /work = director de lucru read-only; fiecare apel transmite un descriptor
 *   de director moștenit de bwrap, fără fallback la o cale mutabilă;
 * - runtime minim read-only: /usr (+ symlink-uri usr-merge), /etc/resolv.conf,
 *   /etc/ssl, /etc/hosts (DNS+TLS pentru provider), /dev minimal;
 * - binarul pi (doar fișierul) + install-ul lui dacă există lângă el,
 *   read-only în /opt/pi-agent; node-ul lui pi (pi-node) dacă e detectat,
 *   read-only în /opt/pi-node — pi 1.8 cere node ≥22, /usr/bin/node de pe
 *   PC e 18 (verificat 2026-12-20);
 * - /tmp tmpfs, HOME=/tmp/home gol — HOME-ul real, auth.json, sesiunile și
 *   restul filesystem-ului nu există în sandbox; fără /proc (deci nici
 *   /proc/self/environ), fără /sys;
 * - mediu minim construit de la zero (--clearenv): PATH, HOME, TMPDIR, LANG,
 *   TZ, TERM, NO_COLOR. Niciun token moștenit. Excepții doar explicite,
 *   alese de integrator: `envAllowlist` (nume de variabile trecute voit) și
 *   `authDirRo` (opt-in ales de Lord 2026-12-20: DOAR fișierele minime
 *   PI_CONFIG_FILES_RO din config-ul pi, montate individual read-only ca
 *   $HOME/.pi/agent/<fișier>; sesiunile/mcp/extensiile/restul HOME nu
 *   există în sandbox. Implicit oprit).
 * - namespace-uri user/ipc/pid/uts separate, --die-with-parent,
 *   --new-session, capabilități aruncate. Rețeaua rămâne partajată. `/work`
 *   este live, nu snapshot; scanarea refuză hardlink-uri și directoare cu alt
 *   proprietar sau scriibile de grup/others. Mutația aceluiași UID ori
 *   privilegiată după scanare și editările concurente rămân în afara protecției.
 *   Configul și variabilele suplimentare trec doar prin opt-in explicit.
 *
 * Output: stdout+stderr COMBINAT plafonat la 64 KiB; la depășire procesul
 * e terminat (SIGKILL) și rezultatul e marcat overflow — memoria core-ului
 * nu crește peste plafon indiferent cât scrie pi. Timeout la fel, cu kill.
 */
import { closeSync, constants as fsConstants, existsSync, fstatSync, lstatSync, openSync, realpathSync, readdirSync } from "node:fs";
import { basename, dirname, join, resolve } from "node:path";

export class DelegateSandboxError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DelegateSandboxError";
  }
}

/** Plafon combinat stdout+stderr pentru pi delegat. */
export const DELEGATE_OUTPUT_CAP_BYTES = 64 * 1024;

/** Fișierele minime de config pi montate RO la opt-in (auth+model+setări). */
export const PI_CONFIG_FILES_RO = ["auth.json", "models.json", "settings.json"] as const;

export interface ConfinedPiOpts {
  /** Binarul pi pe host (fișier; symlink-urile se rezolvă). */
  piBin: string;
  /** Argumentele pi (fără argv[0]). */
  piArgs: string[];
  /** Descriptor de director deja ancorat; caller-ul îl păstrează deschis până se termină promise-ul. */
  sandboxDirFd: number;
  timeoutMs: number;
  /** Implicit: bwrap din PATH. Setat explicit doar de integrator/teste. */
  bwrapPath?: string;
  /**
   * Directorul node-ului lui pi (ex. ~/.local/share/pi-node/current).
   * Implicit: detectat din $HOME/.local/share/pi-node/current dacă există.
   */
  piNodeDir?: string;
  /**
   * Opt-in explicit: directorul de config pi din care se montează RO doar
   * PI_CONFIG_FILES_RO, individual. Implicit absent = pi fără credențiale.
   */
  authDirRo?: string;
  /** Opt-in explicit: nume de variabile de mediu trecute voit la pi. */
  envAllowlist?: string[];
  /** Plafon output combinat; implicit 64 KiB. */
  outputCapBytes?: number;
}

export interface ConfinedPiResult {
  code: number;
  stdout: string;
  stderr: string;
  /** Bytes reținuți (stdout+stderr) — niciodată peste plafon. */
  outputBytes: number;
  overflow: boolean;
  timedOut: boolean;
  durationMs: number;
  sandbox: "bwrap";
  /** Numele fișierelor de config montate RO (niciodată valori). */
  configFilesRo: string[];
}

function realpathOr(p: string): string {
  try { return realpathSync(p); } catch { return resolve(p); }
}

/** Reject hardlinked regular files before the whole pinned tree is exposed at /work. */
function assertNoHardlinkedRegularFiles(rootFd: number): void {
  const directory = fsConstants.O_DIRECTORY;
  const noFollow = fsConstants.O_NOFOLLOW;
  if (process.platform !== "linux" || !existsSync("/proc/self/fd")
    || typeof directory !== "number" || typeof noFollow !== "number") {
    throw new DelegateSandboxError("delegate_to_pi refuzat: verificarea hardlink-urilor cere descriptor-e Linux sigure");
  }
  let rootStat: ReturnType<typeof fstatSync>;
  try { rootStat = fstatSync(rootFd); }
  catch { throw new DelegateSandboxError("delegate_to_pi refuzat: descriptorul sandbox nu este valid"); }
  if (!rootStat.isDirectory()) {
    throw new DelegateSandboxError("delegate_to_pi refuzat: descriptorul sandbox nu este director");
  }

  const visitedDirectories = new Set<string>();
  const scan = (dirFd: number, depth: number): void => {
    if (depth > 256) {
      throw new DelegateSandboxError("delegate_to_pi refuzat: arborele sandbox este prea adânc pentru verificare");
    }
    const dirStat = fstatSync(dirFd);
    // Împiedică alte UID-uri neprivilegiate să introducă intrări după scanare;
    // nu îngheață directorul împotriva aceluiași UID sau a unui actor privilegiat.
    if (dirStat.uid !== process.getuid() || (dirStat.mode & 0o022) !== 0) {
      throw new DelegateSandboxError("delegate_to_pi refuzat: arborele sandbox conține un director cu proprietar diferit sau modificabil de alți utilizatori");
    }
    const dirId = `${dirStat.dev}:${dirStat.ino}`;
    if (visitedDirectories.has(dirId)) {
      throw new DelegateSandboxError("delegate_to_pi refuzat: director repetat în arborele sandbox");
    }
    visitedDirectories.add(dirId);
    const dirPath = `/proc/self/fd/${dirFd}`;
    const entries = readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const childPath = `${dirPath}/${entry.name}`;
      const before = lstatSync(childPath);
      if (before.isSymbolicLink()) {
        throw new DelegateSandboxError("delegate_to_pi refuzat: arborele sandbox conține un symlink");
      }
      if (before.isFile()) {
        if (before.nlink > 1) {
          throw new DelegateSandboxError("delegate_to_pi refuzat: sandbox-ul conține un fișier regulat hardlink");
        }
        const fileFd = openSync(childPath, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK | noFollow);
        try {
          const opened = fstatSync(fileFd);
          const after = lstatSync(childPath);
          if (!opened.isFile() || after.isSymbolicLink()
            || before.dev !== opened.dev || before.ino !== opened.ino
            || opened.dev !== after.dev || opened.ino !== after.ino) {
            throw new DelegateSandboxError("delegate_to_pi refuzat: fișierul s-a schimbat în timpul verificării");
          }
          if (opened.nlink > 1 || after.nlink > 1) {
            throw new DelegateSandboxError("delegate_to_pi refuzat: sandbox-ul conține un fișier regulat hardlink");
          }
        } finally {
          closeSync(fileFd);
        }
      } else if (before.isDirectory()) {
        const childFd = openSync(childPath, fsConstants.O_RDONLY | directory | noFollow);
        try {
          const opened = fstatSync(childFd);
          const after = lstatSync(childPath);
          if (!opened.isDirectory() || after.isSymbolicLink()
            || before.dev !== opened.dev || before.ino !== opened.ino
            || opened.dev !== after.dev || opened.ino !== after.ino) {
            throw new DelegateSandboxError("delegate_to_pi refuzat: directorul s-a schimbat în timpul verificării");
          }
          scan(childFd, depth + 1);
        } finally {
          closeSync(childFd);
        }
      }
    }
  };

  try { scan(rootFd, 0); }
  catch (error) {
    if (error instanceof DelegateSandboxError) throw error;
    throw new DelegateSandboxError("delegate_to_pi refuzat: arborele sandbox nu a putut fi verificat integral");
  }
}

/** Argumentele bwrap (pure, în afară de verificări de existență pe host). */
export function buildBwrapArgv(
  bwrapPath: string,
  opts: ConfinedPiOpts,
): { argv: string[]; env: Record<string, string>; configFilesRo: string[] } {
  const piBin = realpathOr(opts.piBin);
  if (!existsSync(piBin)) {
    throw new DelegateSandboxError(`delegate_to_pi refuzat: binarul pi nu există (${opts.piBin})`);
  }
  if (process.platform !== "linux" || !existsSync("/proc/self/fd")) {
    throw new DelegateSandboxError("delegate_to_pi refuzat: fd-ul sandbox cere /proc/self/fd pe Linux");
  }
  if (!Number.isSafeInteger(opts.sandboxDirFd) || opts.sandboxDirFd < 0) {
    throw new DelegateSandboxError("delegate_to_pi refuzat: descriptorul sandbox nu este valid");
  }
  let rootStat: ReturnType<typeof fstatSync>;
  try { rootStat = fstatSync(opts.sandboxDirFd); }
  catch { throw new DelegateSandboxError("delegate_to_pi refuzat: descriptorul sandbox nu este valid"); }
  if (!rootStat.isDirectory()) {
    throw new DelegateSandboxError("delegate_to_pi refuzat: descriptorul sandbox nu este director");
  }
  const argv: string[] = [
    bwrapPath,
    "--unshare-user", "--unshare-ipc", "--unshare-pid", "--unshare-uts",
    "--hostname", "hades-pi",
    "--die-with-parent", "--new-session", "--cap-drop", "ALL",
    "--ro-bind", "/usr", "/usr",
    "--symlink", "usr/bin", "/bin",
    "--symlink", "usr/lib", "/lib",
    "--symlink", "usr/lib64", "/lib64",
    "--symlink", "usr/sbin", "/sbin",
  ];
  for (const etc of ["/etc/resolv.conf", "/etc/ssl", "/etc/hosts"]) {
    if (existsSync(etc)) argv.push("--ro-bind", etc, etc);
  }
  argv.push(
    "--dev", "/dev",
    "--tmpfs", "/tmp",
    "--dir", "/tmp/home",
    "--ro-bind-fd", "3", "/work",
    // Doar fișierul pi, nu directorul lui (care pe PC conține auth/sesiuni).
    "--ro-bind", piBin, `/opt/pi-agent/bin/${basename(piBin)}`,
  );
  // Install-ul gestionat al lui pi stă lângă bin/: ../install (releases/).
  const installDir = join(dirname(dirname(piBin)), "install");
  if (existsSync(installDir)) argv.push("--ro-bind", realpathOr(installDir), "/opt/pi-agent/install");

  let pathEnv = "/usr/bin:/bin";
  const nodeDirRaw = opts.piNodeDir
    ?? (process.env.HOME ? join(process.env.HOME, ".local/share/pi-node/current") : undefined);
  if (nodeDirRaw && existsSync(nodeDirRaw)) {
    const nodeDir = realpathOr(nodeDirRaw);
    if (!nodeDir.startsWith("/usr/")) {
      argv.push("--ro-bind", nodeDir, "/opt/pi-node");
      pathEnv = "/opt/pi-node/bin:/usr/bin:/bin";
    }
  }

  const configFilesRo: string[] = [];
  if (opts.authDirRo) {
    const authDir = realpathOr(opts.authDirRo);
    if (!existsSync(authDir)) {
      throw new DelegateSandboxError(`delegate_to_pi refuzat: authDirRo nu există (${opts.authDirRo})`);
    }
    if (!existsSync(join(authDir, "auth.json"))) {
      throw new DelegateSandboxError("delegate_to_pi refuzat: opt-in config RO dar auth.json lipsește din directorul indicat");
    }
    argv.push("--dir", "/tmp/home/.pi", "--dir", "/tmp/home/.pi/agent");
    for (const name of PI_CONFIG_FILES_RO) {
      const src = join(authDir, name);
      let st: ReturnType<typeof lstatSync>;
      try { st = lstatSync(src); }
      catch (e) {
        if ((e as { code?: unknown })?.code === "ENOENT") continue;
        throw new DelegateSandboxError(`delegate_to_pi refuzat: ${name} nu a putut fi verificat`);
      }
      if (st.isSymbolicLink() || !st.isFile()) {
        throw new DelegateSandboxError(
          `delegate_to_pi refuzat: ${name} nu este fișier regulat (symlink refuzat)`);
      }
      argv.push("--ro-bind", realpathOr(src), `/tmp/home/.pi/agent/${name}`);
      configFilesRo.push(name);
    }
  }

  const env: Record<string, string> = {
    PATH: pathEnv,
    HOME: "/tmp/home",
    TMPDIR: "/tmp",
    LANG: "C.UTF-8",
    TZ: "UTC",
    TERM: "dumb",
    NO_COLOR: "1",
  };
  for (const name of opts.envAllowlist ?? []) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }

  argv.push("--chdir", "/work", "--clearenv");
  for (const [k, v] of Object.entries(env)) argv.push("--setenv", k, v);
  argv.push("--", `/opt/pi-agent/bin/${basename(piBin)}`, ...opts.piArgs);
  return { argv, env, configFilesRo };
}

const probeCache = new Map<string, Promise<string>>();

/**
 * Găsește bwrap și dovedește că sandbox-ul chiar pornește pe mașina asta
 * (user namespaces permise etc.). Orice eșec = refuz, fără fallback liber.
 */
export function probeBwrap(bwrapPath?: string): Promise<string> {
  const candidate = bwrapPath ?? Bun.which("bwrap") ?? "";
  const cached = probeCache.get(candidate);
  if (cached) return cached;
  const probe = (async (): Promise<string> => {
    if (candidate === "" || !existsSync(candidate)) {
      throw new DelegateSandboxError(
        "delegate_to_pi refuzat: bubblewrap (bwrap) lipsește — delegarea nesandboxată nu e permisă",
      );
    }
    const directory = fsConstants.O_DIRECTORY;
    if (typeof directory !== "number") {
      throw new DelegateSandboxError("delegate_to_pi refuzat: lipsesc flag-urile pentru descriptorul de director");
    }
    let probeFd: number;
    try { probeFd = openSync("/usr", fsConstants.O_RDONLY | directory); }
    catch {
      throw new DelegateSandboxError("delegate_to_pi refuzat: nu s-a putut deschide fd-ul de probă pentru /usr");
    }
    try {
      const proc = Bun.spawn([
        candidate,
        "--unshare-user", "--unshare-ipc", "--unshare-pid", "--unshare-uts",
        "--die-with-parent", "--new-session", "--cap-drop", "ALL",
        "--ro-bind-fd", "3", "/usr",
        "--symlink", "usr/bin", "/bin",
        "--symlink", "usr/lib", "/lib",
        "--symlink", "usr/lib64", "/lib64",
        "--symlink", "usr/sbin", "/sbin",
        "--dev", "/dev", "--tmpfs", "/tmp",
        "--clearenv", "--setenv", "PATH", "/usr/bin:/bin",
        "--", "/bin/true",
      ], { stdio: ["ignore", "pipe", "pipe", probeFd], env: {} });
      const [err, code] = await Promise.all([new Response(proc.stderr).text(), proc.exited]);
      if (code !== 0) {
        throw new DelegateSandboxError(
          `delegate_to_pi refuzat: proba bwrap cu --ro-bind-fd a eșuat (cod ${code}: ${err.trim().slice(0, 200)}) — delegarea nesandboxată nu e permisă`,
        );
      }
    } finally {
      closeSync(probeFd);
    }
    return candidate;
  })();
  // Un eșec nu se cache-uiește: dacă Lord instalează bwrap, următoarea
  // delegare trebuie să-l vadă fără restart de core.
  probe.catch(() => probeCache.delete(candidate));
  probeCache.set(candidate, probe);
  return probe;
}

/** Rulează pi confinat; output combinat plafonat, kill la depășire/timeout. */
export async function runConfinedPi(opts: ConfinedPiOpts): Promise<ConfinedPiResult> {
  const bwrapPath = await probeBwrap(opts.bwrapPath);
  const { argv, configFilesRo } = buildBwrapArgv(bwrapPath, opts);
  // bwrap expune întregul arbore RO; fără verificarea aceasta, Pi ar putea citi
  // un inode extern printr-un hardlink chiar dacă read_file din Core îl refuză.
  assertNoHardlinkedRegularFiles(opts.sandboxDirFd);
  const cap = opts.outputCapBytes ?? DELEGATE_OUTPUT_CAP_BYTES;
  const started = Date.now();

  const proc = Bun.spawn(argv, {
    stdio: ["ignore", "pipe", "pipe", opts.sandboxDirFd], env: {},
  });
  let retained = 0;
  let overflow = false;
  let timedOut = false;
  const outChunks: Uint8Array[] = [];
  const errChunks: Uint8Array[] = [];

  const kill = () => { try { proc.kill(9); } catch { /* deja mort */ } };
  const timer = setTimeout(() => { timedOut = true; kill(); }, opts.timeoutMs);

  const drain = async (stream: ReadableStream<Uint8Array>, sink: Uint8Array[]): Promise<void> => {
    const reader = stream.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      if (!value || value.length === 0) continue;
      if (retained + value.length > cap) {
        const room = Math.max(0, cap - retained);
        if (room > 0) { sink.push(value.subarray(0, room)); retained += room; }
        if (!overflow) { overflow = true; kill(); }
        // După kill mai pot veni bytes deja în pipe — îi aruncăm, nu-i reținem.
        continue;
      }
      sink.push(value);
      retained += value.length;
    }
  };

  try {
    const [, , code] = await Promise.all([
      drain(proc.stdout, outChunks),
      drain(proc.stderr, errChunks),
      proc.exited,
    ]);
    const decode = (chunks: Uint8Array[]): string => {
      let all: Uint8Array = new Uint8Array(0);
      for (const c of chunks) {
        const next = new Uint8Array(all.length + c.length);
        next.set(all, 0);
        next.set(c, all.length);
        all = next;
      }
      return new TextDecoder().decode(all);
    };
    return {
      code,
      stdout: decode(outChunks),
      stderr: decode(errChunks),
      outputBytes: retained,
      overflow,
      timedOut,
      durationMs: Date.now() - started,
      sandbox: "bwrap",
      configFilesRo,
    };
  } finally {
    clearTimeout(timer);
  }
}
/** True doar pentru fișierele de config pi permise RO în sandbox. */
export function isPiConfigFileRo(name: string): boolean {
  return (PI_CONFIG_FILES_RO as readonly string[]).includes(name);
}
