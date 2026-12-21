/**
 * Web read-only cu poartă — search + fetch pagină, pentru Hades core.
 *
 * Ce face: `webSearch` (DuckDuckGo HTML, fără cheie) și `webFetch`
 * (GET, text extras din HTML). Rezultatele poartă URL-ul sursă, pentru citare.
 * Evenimentele/ledger-ul le scrie integratorul; modulul e pur, fără stare.
 *
 * Ce NU face, prin construcție:
 * - fără login, cookie-uri, header-e de autentificare sau submit de formulare
 *   (doar GET, fără body);
 * - fără scheme non-http/https, fără credențiale în URL, fără porturi
 *   în afara 80/443;
 * - fără gazde private/loopback/link-local/CGNAT (100.64/10, inclusiv
 *   tailnet-ul), localhost, nume intranet (un singur label, .local, .internal
 *   etc.) și IPv6 private — nici direct, nici prin redirect (fiecare hop e
 *   revalidat, redirect manual, max 3).
 *
 * Anti DNS-rebinding, închis la conexiune (fix Gimi 5): gazda e rezolvată
 * O SINGURĂ dată per hop, TOATE adresele returnate trebuie să fie publice
 * (fail-closed: eroare sau listă goală = refuz), iar socketul se deschide
 * direct la un IP validat din lista aceea (transport propriu node:net /
 * node:tls, fără dependențe) — numele nu mai e rezolvat a doua oară, deci
 * un răspuns DNS schimbat între validare și conectare nu poate muta
 * conexiunea pe IP privat. Host și SNI rămân numele original, certificatul
 * e verificat contra numelui (rejectUnauthorized), ALPN http/1.1.
 *
 * Excepție de mediu, explicită: în spatele unui proxy de egress cu DNS
 * fake-IP (verificat în VM-ul Muse, 2026-12-20: orice nume rezolvă local la
 * 198.18.0.0/15, rezoluția reală o face proxy-ul), pinning-ul pe IP-ul
 * sintetic nu are sens — integratorul poate seta `dnsCheck: false` conștient,
 * pentru mediul acela; atunci se folosește fetch-ul global și protecția
 * anti-rebinding cade pe proxy-ul de egress. Verificările pe
 * literal/hostname/redirect rămân active oricum. Implicit e activ; pe o
 * rețea normală (PC-ul lui Lord) rămâne activ și conexiunea e pinată.
 * `fetchFn` injectat (doar teste) ocolește la fel transportul pinat.
 *
 * Limite: timeout (implicit 10s, plafon 30s, pe toată lanțarea de
 * redirecturi), mărime răspuns (implicit 512 KiB la fetch, 256 KiB la
 * search, plafon 2 MiB), rezultate search max 5.
 */

export class WebGateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "WebGateError";
  }
}

/** Răspuns minimal — `fetch`-ul real e compatibil structural. */
export interface WebResponseLike {
  status: number;
  headers: { get(name: string): string | null };
  body?: ReadableStream<Uint8Array> | null;
  text(): Promise<string>;
}

export interface WebRequestInit {
  method: "GET";
  redirect: "manual";
  headers: Record<string, string>;
  signal: AbortSignal;
}

export type FetchLike = (url: string, init: WebRequestInit) => Promise<WebResponseLike>;
export type ResolveDns = (hostname: string) => Promise<string[]>;

/** Cerere pe socket pinat: IP-ul e deja validat public, numele rămâne Host/SNI. */
export interface PinnedRequest {
  url: URL;
  /** IP-ul validat la care se deschide socketul — singura rezoluție folosită. */
  ip: string;
  headers: Record<string, string>;
  signal: AbortSignal;
}

export type TransportLike = (req: PinnedRequest) => Promise<WebResponseLike>;

export interface WebOpts {
  /**
   * Injectabil pentru teste; implicit transportul pinat pe IP validat.
   * Dacă e setat, ocolește pinning-ul (calea legacy) — doar pentru teste.
   */
  fetchFn?: FetchLike;
  /** Injectabil pentru teste: observă IP-ul pinat la transport. */
  transportFn?: TransportLike;
  /** Injectabil pentru teste; implicit rezoluție DNS reală (node:dns). */
  resolveDns?: ResolveDns;
  /**
   * Implicit true. Pune false DOAR în mediu cu proxy de egress + DNS
   * fake-IP, unde rezoluția locală e sintetică (vezi antetul fișierului);
   * atunci protecția anti-rebinding cade pe proxy.
   */
  dnsCheck?: boolean;
  /** Implicit 10_000, clamp [100, 30_000]. Acoperă tot lanțul de redirecturi. */
  timeoutMs?: number;
  /** Implicit 512 KiB (fetch) / 256 KiB (search), clamp [1 KiB, 2 MiB]. */
  maxBytes?: number;
  /** Implicit 3, clamp [0, 3]. */
  maxRedirects?: number;
  userAgent?: string;
}

export interface WebSearchOpts extends WebOpts {
  /** Implicit 5, clamp [1, 5]. */
  maxResults?: number;
}

export interface WebSearchResult {
  title: string;
  url: string;
  snippet: string;
}

export interface WebFetchResult {
  /** URL-ul final, după redirecturi — sursa de citat. */
  url: string;
  title: string;
  text: string;
  truncated: boolean;
}

export const WEB_LIMITS = {
  timeoutMs: { default: 10_000, min: 100, max: 30_000 },
  maxBytes: { default: 512 * 1024, searchDefault: 256 * 1024, min: 1024, max: 2 * 1024 * 1024 },
  maxRedirects: { default: 3, max: 3 },
  maxResults: { default: 5, max: 5 },
} as const;

const DEFAULT_USER_AGENT = "HadesCore/0.7 (read-only web tool)";

// ---------------------------------------------------------------------------
// IP-uri publice vs private/rezervate
// ---------------------------------------------------------------------------

function parseIpv4(s: string): number[] | null {
  const parts = s.split(".");
  if (parts.length !== 4) return null;
  const out: number[] = [];
  for (const p of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(p)) return null;
    const n = Number(p);
    if (n > 255) return null;
    out.push(n);
  }
  return out;
}

function ipv4ToInt(o: number[]): number {
  return (((o[0] ?? 0) << 24) | ((o[1] ?? 0) << 16) | ((o[2] ?? 0) << 8) | (o[3] ?? 0)) >>> 0;
}

/** [bază, biți prefix] — tot ce nu e rutabil public. */
const IPV4_BLOCKED: Array<[number[], number]> = [
  [[0, 0, 0, 0], 8], // "this network"
  [[10, 0, 0, 0], 8], // privat
  [[100, 64, 0, 0], 10], // CGNAT — inclusiv tailnet Tailscale
  [[127, 0, 0, 0], 8], // loopback
  [[169, 254, 0, 0], 16], // link-local (inclusiv metadata cloud)
  [[172, 16, 0, 0], 12], // privat
  [[192, 0, 0, 0], 24], // IETF special
  [[192, 0, 2, 0], 24], // TEST-NET-1
  [[192, 88, 99, 0], 24], // 6to4 relay, deprecat
  [[192, 168, 0, 0], 16], // privat
  [[198, 18, 0, 0], 15], // benchmarking
  [[198, 51, 100, 0], 24], // TEST-NET-2
  [[203, 0, 113, 0], 24], // TEST-NET-3
  [[224, 0, 0, 0], 4], // multicast
  [[240, 0, 0, 0], 4], // rezervat, inclusiv 255.255.255.255
];

function isPublicIpv4(octets: number[]): boolean {
  const ip = ipv4ToInt(octets);
  return !IPV4_BLOCKED.some(([base, bits]) => {
    const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
    return (ip & mask) === (ipv4ToInt(base) & mask);
  });
}

/** IPv6 → 16 bytes, sau null dacă nu parsează. Acceptă coadă IPv4 înglobată. */
function parseIpv6(s: string): number[] | null {
  let str = s.toLowerCase();
  if (str.includes("%")) return null; // zone id — niciodată public
  if (str.includes(".")) {
    const lastColon = str.lastIndexOf(":");
    if (lastColon < 0) return null;
    const v4 = parseIpv4(str.slice(lastColon + 1));
    if (!v4) return null;
    const g1 = (((v4[0] ?? 0) << 8) | (v4[1] ?? 0)).toString(16);
    const g2 = (((v4[2] ?? 0) << 8) | (v4[3] ?? 0)).toString(16);
    str = `${str.slice(0, lastColon + 1)}${g1}:${g2}`;
  }
  const halves = str.split("::");
  if (halves.length > 2) return null;
  const parseGroups = (part: string): number[] | null => {
    if (part === "") return [];
    const groups: number[] = [];
    for (const g of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(g)) return null;
      groups.push(parseInt(g, 16));
    }
    return groups;
  };
  const head = parseGroups(halves[0] ?? "");
  if (!head) return null;
  let groups: number[];
  if (halves.length === 2) {
    const tail = parseGroups(halves[1] ?? "");
    if (!tail || head.length + tail.length > 7) return null;
    groups = [...head, ...new Array<number>(8 - head.length - tail.length).fill(0), ...tail];
  } else {
    if (head.length !== 8) return null;
    groups = head;
  }
  const bytes: number[] = [];
  for (const g of groups) bytes.push(g >> 8, g & 0xff);
  return bytes;
}

/** [prefix bytes, biți prefix] — IPv6 nepublic. */
const IPV6_BLOCKED: Array<[number[], number]> = [
  [[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], 128], // :: nespecificat
  [[0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1], 128], // ::1 loopback
  [[0x00, 0x64, 0xff, 0x9b], 96], // NAT64 well-known (poate îngloba privat)
  [[0x00, 0x64, 0xff, 0x9b, 0x00, 0x01], 48], // NAT64 local-use
  [[0x01, 0x00], 64], // discard-only 100::/64
  [[0x20, 0x01, 0x00, 0x00], 32], // Teredo
  [[0x20, 0x01, 0x0d, 0xb8], 32], // documentație
  [[0x20, 0x01, 0x00, 0x20], 28], // ORCHIDv2
  [[0xfc], 7], // ULA fc00::/7
  [[0xfe, 0x80], 10], // link-local fe80::/10
  [[0xff], 8], // multicast
];

function prefixMatches(bytes: number[], prefix: number[], bits: number): boolean {
  for (let i = 0; i < bits; i++) {
    const byteIdx = i >> 3;
    const bit = 7 - (i & 7);
    if ((((bytes[byteIdx] ?? 0) >> bit) & 1) !== (((prefix[byteIdx] ?? 0) >> bit) & 1)) return false;
  }
  return true;
}

function isPublicIpv6(bytes: number[]): boolean {
  // IPv4-mapped ::ffff:a.b.c.d — judecă adresa înglobată după regulile v4.
  if (prefixMatches(bytes, [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0xff, 0xff], 96)) {
    return isPublicIpv4(bytes.slice(12));
  }
  // 6to4 2002::/16 — IPv4 înglobat în bytes 2–5.
  if (prefixMatches(bytes, [0x20, 0x02], 16)) {
    return isPublicIpv4(bytes.slice(2, 6));
  }
  return !IPV6_BLOCKED.some(([prefix, bits]) => prefixMatches(bytes, prefix, bits));
}

/** Pur: e adresa IP (v4 sau v6, cu sau fără paranteze) rutabilă public? */
export function isPublicIp(ip: string): boolean {
  const s = ip.trim().replace(/^\[(.*)\]$/, "$1");
  const v4 = parseIpv4(s);
  if (v4) return isPublicIpv4(v4);
  if (s.includes(":")) {
    const v6 = parseIpv6(s);
    return v6 !== null && isPublicIpv6(v6);
  }
  return false;
}

// ---------------------------------------------------------------------------
// Validare URL (sincron, fără DNS)
// ---------------------------------------------------------------------------

const BLOCKED_SUFFIXES = [".localhost", ".local", ".internal", ".home", ".lan", ".corp", ".intranet"];

/**
 * Validează un URL pentru fetch public read-only. Aruncă WebGateError la
 * orice refuz; întoarce URL-ul parsat dacă trece. Parserul WHATWG
 * normalizează formele obfuscate (0x7f.1, 2130706433 → 127.0.0.1), deci
 * verificarea pe hostname-ul normalizat prinde și trucurile de encoding.
 */
export function validatePublicUrl(input: string): URL {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new WebGateError(`URL invalid: ${input}`);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new WebGateError(`Schemă respinsă (doar http/https): ${url.protocol}`);
  }
  if (url.username !== "" || url.password !== "") {
    throw new WebGateError("Credențiale în URL respinse");
  }
  if (url.port !== "" && url.port !== "80" && url.port !== "443") {
    throw new WebGateError(`Port respins (doar 80/443): ${url.port}`);
  }
  const host = url.hostname.toLowerCase().replace(/\.$/, "");
  if (host === "") throw new WebGateError("URL fără gazdă");

  if (host.startsWith("[")) {
    if (!isPublicIp(host)) throw new WebGateError(`Gazdă IPv6 nepublică respinsă: ${host}`);
    return url;
  }
  const v4 = parseIpv4(host);
  if (v4) {
    if (!isPublicIpv4(v4)) throw new WebGateError(`Gazdă IP nepublică respinsă: ${host}`);
    return url;
  }
  if (isLoopbackHostname(host) || BLOCKED_SUFFIXES.some((s) => host.endsWith(s))) {
    throw new WebGateError(`Gazdă locală/intranet respinsă: ${host}`);
  }
  if (!host.includes(".")) {
    throw new WebGateError(`Nume de gazdă fără domeniu respins (intranet?): ${host}`);
  }
  return url;
}

// ---------------------------------------------------------------------------
// DNS anti-rebinding
// ---------------------------------------------------------------------------

async function defaultResolveDns(hostname: string): Promise<string[]> {
  // Import dinamic: bun.d.ts nu declară node:dns, iar modulul trebuie să
  // rămână fără dependențe și typecheckabil cu declarațiile existente.
  const spec: string = "node:dns/promises";
  const mod = (await import(spec)) as {
    lookup(host: string, opts: { all: true }): Promise<Array<{ address: string }>>;
  };
  const rows = await mod.lookup(hostname, { all: true });
  return rows.map((r) => r.address);
}

/**
 * Rezolvă gazda o singură dată și întoarce adresele validate — socketul se
 * deschide la una dintre ele, fără a doua rezoluție. Fail-closed: eroare,
 * listă goală sau orice adresă nepublică = refuz (chiar dacă altele sunt
 * publice: un răspuns mixt e semn de rebinding, nu de alegere).
 */
async function resolveValidatedAddresses(hostname: string, resolveDns: ResolveDns): Promise<string[]> {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (host.startsWith("[")) return [host.slice(1, -1)]; // literal v6, deja validat
  if (parseIpv4(host)) return [host]; // literal v4, deja validat
  let addresses: string[];
  try {
    addresses = await resolveDns(host);
  } catch (e) {
    throw new WebGateError(`Rezoluție DNS eșuată pentru ${host}: ${e instanceof Error ? e.message : String(e)}`);
  }
  if (addresses.length === 0) {
    throw new WebGateError(`Rezoluție DNS goală pentru ${host} (refuz fail-closed)`);
  }
  for (const addr of addresses) {
    if (!isPublicIp(addr)) {
      throw new WebGateError(`Gazdă respinsă: ${host} rezolvă la IP nepublic ${addr}`);
    }
  }
  return addresses;
}

// ---------------------------------------------------------------------------
// Transport pinat: socket direct la IP-ul validat, Host/SNI = numele original
// ---------------------------------------------------------------------------

interface SocketLike {
  on(event: string, fn: (...args: never[]) => void): void;
  write(data: string): void;
  destroy(err?: Error): void;
  end(): void;
}

const MAX_HEADER_BYTES = 64 * 1024;

function concatBytes(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function findHeaderEnd(buf: Uint8Array): number {
  for (let i = 0; i + 3 < buf.length; i++) {
    if (buf[i] === 13 && buf[i + 1] === 10 && buf[i + 2] === 13 && buf[i + 3] === 10) return i;
  }
  return -1;
}

/**
 * GET HTTP/1.1 pe socket deschis la `req.ip` (deja validat public de
 * apelant). Pentru https: TLS cu SNI = hostname și verificare de certificat
 * contra hostname-ului — pinning-ul nu slăbește TLS-ul. `opts.ca` există
 * doar pentru teste cu certificat local; poarta publică nu îl expune.
 */
export async function pinnedTransport(
  req: PinnedRequest,
  opts: { ca?: string } = {},
): Promise<WebResponseLike> {
  const { url, ip } = req;
  const isTls = url.protocol === "https:";
  const port = url.port !== "" ? Number(url.port) : isTls ? 443 : 80;
  const hostname = url.hostname.replace(/^\[(.*)\]$/, "$1");
  const hostIsIp = parseIpv4(hostname) !== null || hostname.includes(":");

  // Import dinamic, ca la DNS: bun.d.ts nu declară node:net/node:tls.
  const netSpec: string = "node:net";
  const tlsSpec: string = "node:tls";
  const net = (await import(netSpec)) as {
    connect(o: { host: string; port: number }): SocketLike;
  };
  const tls = (await import(tlsSpec)) as {
    connect(o: Record<string, unknown>): SocketLike;
  };

  return await new Promise<WebResponseLike>((resolvePromise, rejectPromise) => {
    let settled = false;
    let socket: SocketLike;
    try {
      socket = isTls
        ? tls.connect({
            host: ip, port,
            // SNI + verificare certificat pe nume, nu pe IP pinat.
            servername: hostIsIp ? undefined : hostname,
            rejectUnauthorized: true,
            ALPNProtocols: ["http/1.1"],
            ...(opts.ca ? { ca: opts.ca } : {}),
          })
        : net.connect({ host: ip, port });
    } catch (e) {
      rejectPromise(e instanceof Error ? e : new Error(String(e)));
      return;
    }

    let buf: Uint8Array = new Uint8Array(0);
    let headersDone = false;
    let bodyController: ReadableStreamDefaultController<Uint8Array> | null = null;
    // Decodor corp: chunked | content-length | până la închidere.
    let mode: "chunked" | "length" | "close" = "close";
    let remaining = 0;
    let chunkLeft = -1; // -1 = aștept linia de mărime
    let bodyEnded = false;

    const fail = (err: Error) => {
      try { socket.destroy(); } catch { /* deja închis */ }
      if (!settled) { settled = true; rejectPromise(err); }
      else if (!bodyEnded) {
        bodyEnded = true;
        try { bodyController?.error(err); } catch { /* cititor plecat */ }
      }
    };

    const endBody = () => {
      if (bodyEnded) return;
      bodyEnded = true;
      try { bodyController?.close(); } catch { /* cititor plecat */ }
      try { socket.end(); } catch { /* deja închis */ }
    };

    const emit = (bytes: Uint8Array) => {
      if (bytes.length === 0 || bodyEnded) return;
      try { bodyController?.enqueue(bytes); } catch { fail(new Error("cititor corp închis")); }
    };

    /** Consumă din buf cât se poate din corp; întoarce false la eroare. */
    const pumpBody = (): boolean => {
      for (;;) {
        if (mode === "length") {
          if (remaining === 0) { endBody(); return true; }
          if (buf.length === 0) return true;
          const take = Math.min(buf.length, remaining);
          emit(buf.subarray(0, take));
          buf = buf.subarray(take);
          remaining -= take;
          if (remaining === 0) { endBody(); return true; }
          return true;
        }
        if (mode === "close") {
          if (buf.length > 0) { emit(buf); buf = new Uint8Array(0); }
          return true;
        }
        // chunked
        if (chunkLeft === -1) {
          // linia de mărime se termină cu un singur CRLF:
          let idx = -1;
          for (let i = 0; i + 1 < buf.length; i++) {
            if (buf[i] === 13 && buf[i + 1] === 10) { idx = i; break; }
          }
          if (idx < 0) {
            if (buf.length > 1024) { fail(new Error("linie chunk prea lungă")); return false; }
            return true;
          }
          const line = new TextDecoder().decode(buf.subarray(0, idx)).split(";")[0]?.trim() ?? "";
          const size = parseInt(line, 16);
          if (!/^[0-9a-fA-F]+$/.test(line) || Number.isNaN(size)) {
            fail(new Error(`mărime chunk invalidă: ${line}`));
            return false;
          }
          buf = buf.subarray(idx + 2);
          if (size === 0) { endBody(); return true; }
          chunkLeft = size;
          continue;
        }
        if (buf.length === 0) return true;
        const take = Math.min(buf.length, chunkLeft);
        emit(buf.subarray(0, take));
        buf = buf.subarray(take);
        chunkLeft -= take;
        if (chunkLeft === 0) {
          if (buf.length < 2) return true; // aștept CRLF-ul de după chunk
          if (buf[0] !== 13 || buf[1] !== 10) { fail(new Error("chunk fără CRLF final")); return false; }
          buf = buf.subarray(2);
          chunkLeft = -1;
          continue;
        }
        return true;
      }
    };

    const onData = (chunk: Uint8Array) => {
      buf = concatBytes(buf, chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk as ArrayBuffer));
      if (headersDone) { pumpBody(); return; }
      for (;;) {
        const end = findHeaderEnd(buf);
        if (end < 0) {
          if (buf.length > MAX_HEADER_BYTES) fail(new Error("header-e răspuns prea mari"));
          return;
        }
        const headText = new TextDecoder().decode(buf.subarray(0, end));
        buf = buf.subarray(end + 4);
        const lines = headText.split("\r\n");
        const statusMatch = /^HTTP\/1\.[01] (\d{3})\b/.exec(lines[0] ?? "");
        if (!statusMatch) { fail(new Error(`linie de status invalidă: ${lines[0] ?? ""}`)); return; }
        const status = Number(statusMatch[1]);
        if (status >= 100 && status < 200) {
          if (status === 101) { fail(new Error("101 Switching Protocols respins")); return; }
          continue; // răspuns intermediar (ex. 100 Continue) — urmează cel real
        }
        const headers = new Map<string, string>();
        for (const line of lines.slice(1)) {
          const colon = line.indexOf(":");
          if (colon <= 0) continue;
          const name = line.slice(0, colon).trim().toLowerCase();
          const value = line.slice(colon + 1).trim();
          headers.set(name, headers.has(name) ? `${headers.get(name)}, ${value}` : value);
        }
        const ce = (headers.get("content-encoding") ?? "identity").toLowerCase();
        if (ce !== "identity" && ce !== "") {
          // Am cerut identity; un server care comprimă oricum ar da text
          // garbled — eroare cinstită în loc de conținut corupt tăcut.
          fail(new Error(`content-encoding nesolicitat respins: ${ce}`));
          return;
        }
        const te = (headers.get("transfer-encoding") ?? "").toLowerCase();
        const cl = headers.get("content-length");
        if (te.includes("chunked")) mode = "chunked";
        else if (cl !== undefined && /^\d+$/.test(cl.trim())) {
          mode = "length";
          remaining = Number(cl.trim());
        } else mode = "close";
        if (status === 204 || status === 304) { mode = "length"; remaining = 0; }

        headersDone = true;
        settled = true;
        const body = new ReadableStream<Uint8Array>({
          start(controller) { bodyController = controller; },
          cancel() { try { socket.destroy(); } catch { /* deja închis */ } },
        });
        resolvePromise({
          status,
          headers: { get: (n: string) => headers.get(n.toLowerCase()) ?? null },
          body,
          text: async () => {
            const reader = body.getReader();
            const parts: Uint8Array[] = [];
            for (;;) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value) parts.push(value);
            }
            let all: Uint8Array = new Uint8Array(0);
            for (const p of parts) all = concatBytes(all, p);
            return new TextDecoder().decode(all);
          },
        });
        pumpBody();
        return;
      }
    };

    socket.on("data", onData as never);
    socket.on("error", ((err: Error) => fail(err)) as never);
    socket.on("close", (() => {
      if (!headersDone) fail(new Error(`conexiune închisă înainte de răspuns (${hostname} via ${ip})`));
      else if (mode === "close") { pumpBody(); endBody(); }
      else if (!bodyEnded && (mode === "length" ? remaining > 0 : chunkLeft !== -1 || buf.length > 0)) {
        // Corp trunchiat de închiderea socketului — semnalat, nu tăcut.
        if (mode === "chunked" && chunkLeft === -1 && buf.length === 0) endBody();
        else fail(new Error("corp răspuns trunchiat (socket închis devreme)"));
      }
    }) as never);

    const onAbort = () => fail(new Error(`cerere anulată (${hostname})`));
    if (req.signal.aborted) { onAbort(); return; }
    req.signal.addEventListener("abort", onAbort, { once: true });

    const path = `${url.pathname || "/"}${url.search}`;
    const defaultPort = isTls ? 443 : 80;
    const hostHeader = url.port !== "" && Number(url.port) !== defaultPort
      ? `${url.hostname}:${url.port}`
      : url.hostname;
    const lines = [
      `GET ${path} HTTP/1.1`,
      `host: ${hostHeader}`,
      ...Object.entries(req.headers).map(([k, v]) => `${k}: ${v}`),
      "accept-encoding: identity",
      "connection: close",
      "",
      "",
    ];
    const send = () => { try { socket.write(lines.join("\r\n")); } catch (e) { fail(e as Error); } };
    if (isTls) socket.on("secureConnect", send as never);
    else socket.on("connect", send as never);
  });
}

// ---------------------------------------------------------------------------
// GET păzit: validare + DNS + timeout + redirect manual + limită bytes
// ---------------------------------------------------------------------------

interface ResolvedOpts {
  fetchFn: FetchLike | null;
  transportFn: TransportLike;
  resolveDns: ResolveDns;
  dnsCheck: boolean;
  timeoutMs: number;
  maxBytes: number;
  maxRedirects: number;
  userAgent: string;
}

function clamp(n: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.floor(n)));
}

/** Non-finit (NaN/±Infinity) sau absent → default-ul documentat, apoi clamp. */
function numClamp(valoare: number | undefined, fallback: number, min: number, max: number): number {
  const n = typeof valoare === "number" && Number.isFinite(valoare) ? valoare : fallback;
  return clamp(n, min, max);
}

function resolveOpts(opts: WebOpts, defaultMaxBytes: number): ResolvedOpts {
  return {
    fetchFn: opts.fetchFn ?? null,
    transportFn: opts.transportFn ?? ((req) => pinnedTransport(req)),
    resolveDns: opts.resolveDns ?? defaultResolveDns,
    dnsCheck: opts.dnsCheck ?? true,
    timeoutMs: numClamp(opts.timeoutMs, WEB_LIMITS.timeoutMs.default, WEB_LIMITS.timeoutMs.min, WEB_LIMITS.timeoutMs.max),
    maxBytes: numClamp(opts.maxBytes, defaultMaxBytes, WEB_LIMITS.maxBytes.min, WEB_LIMITS.maxBytes.max),
    maxRedirects: numClamp(opts.maxRedirects, WEB_LIMITS.maxRedirects.default, 0, WEB_LIMITS.maxRedirects.max),
    userAgent: opts.userAgent ?? DEFAULT_USER_AGENT,
  };
}

async function readBodyLimited(
  res: WebResponseLike,
  maxBytes: number,
): Promise<{ bytes: Uint8Array; truncated: boolean }> {
  if (res.body) {
    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    let truncated = false;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.length === 0) continue;
      chunks.push(value);
      total += value.length;
      if (total > maxBytes) {
        truncated = true;
        try { await reader.cancel(); } catch { /* deja închis */ }
        break;
      }
    }
    const bytes = new Uint8Array(Math.min(total, maxBytes));
    let offset = 0;
    for (const chunk of chunks) {
      if (offset >= bytes.length) break;
      const part = chunk.subarray(0, bytes.length - offset);
      bytes.set(part, offset);
      offset += part.length;
    }
    return { bytes, truncated };
  }
  // Fallback pentru fetch injectat fără stream: citește tot, apoi taie.
  // Fetch-ul real are mereu body stream, deci limita se aplică la citire.
  const all = new TextEncoder().encode(await res.text());
  return { bytes: all.subarray(0, maxBytes), truncated: all.length > maxBytes };
}

function decodeBytes(bytes: Uint8Array, contentType: string): string {
  const charset = /charset=([\w-]+)/i.exec(contentType)?.[1];
  if (charset && charset.toLowerCase() !== "utf-8") {
    try {
      return new TextDecoder(charset).decode(bytes);
    } catch {
      /* etichetă necunoscută — cade pe utf-8 */
    }
  }
  return new TextDecoder("utf-8").decode(bytes);
}

/** Anulează corpul unui răspuns aruncat (redirect / non-2xx), best-effort. */
async function cancelBody(res: WebResponseLike): Promise<void> {
  try { await res.body?.cancel(); } catch { /* deja închis / anulat */ }
}

interface GuardedResponse {
  finalUrl: string;
  contentType: string;
  bodyText: string;
  truncated: boolean;
}

async function guardedGet(rawUrl: string, o: ResolvedOpts): Promise<GuardedResponse> {
  let current = validatePublicUrl(rawUrl);
  const deadline = Date.now() + o.timeoutMs;

  for (let hop = 0; ; hop++) {
    // Pinning activ doar pe calea reală: dnsCheck pornit și fără fetch
    // injectat. Rezoluția se face o dată, aici; transportul primește IP-ul.
    const pinned = o.dnsCheck && o.fetchFn === null;
    const timeoutMsg = () => `Timeout după ${o.timeoutMs}ms la ${current.href}`;
    let addresses: string[] = [];
    if (o.dnsCheck) {
      const dnsRemaining = deadline - Date.now();
      if (dnsRemaining <= 0) throw new Error(timeoutMsg());
      let dnsTimer = 0;
      const dnsTimeout = new Promise<never>((_resolve, reject) => {
        dnsTimer = setTimeout(() => reject(new Error(timeoutMsg())), dnsRemaining);
      });
      try {
        addresses = await Promise.race([
          resolveValidatedAddresses(current.hostname, o.resolveDns),
          dnsTimeout,
        ]);
      } finally {
        clearTimeout(dnsTimer);
      }
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new Error(timeoutMsg());

    current.hash = "";
    const ctrl = new AbortController();
    let timer = 0;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        ctrl.abort();
        reject(new Error(`Timeout după ${o.timeoutMs}ms la ${current.href}`));
      }, remaining);
    });
    const headers = {
      "user-agent": o.userAgent,
      accept: "text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5",
      "accept-language": "ro-RO,ro;q=0.9,en;q=0.8",
    };
    const request = async (): Promise<WebResponseLike> => {
      if (!pinned) {
        const fetchFn = o.fetchFn ?? ((url: string, init: WebRequestInit) => fetch(url, init));
        return fetchFn(current.href, {
          method: "GET", redirect: "manual", headers, signal: ctrl.signal,
        });
      }
      // Încearcă IP-urile validate pe rând (GET idempotent); toate sunt
      // publice prin construcție, deci fallback-ul nu deschide rebinding.
      let lastErr: Error | null = null;
      for (const ip of addresses) {
        if (ctrl.signal.aborted) break;
        try {
          return await o.transportFn({ url: current, ip, headers, signal: ctrl.signal });
        } catch (e) {
          lastErr = e instanceof Error ? e : new Error(String(e));
        }
      }
      throw lastErr ?? new Error(`fără adrese validate pentru ${current.hostname}`);
    };
    try {
      const res = await Promise.race([request(), timeout]);

      if ([301, 302, 303, 307, 308].includes(res.status)) {
        await cancelBody(res);
        const location = res.headers.get("location");
        if (!location) throw new Error(`Redirect ${res.status} fără Location la ${current.href}`);
        if (hop >= o.maxRedirects) {
          throw new Error(`Prea multe redirecturi (max ${o.maxRedirects}) de la ${rawUrl}`);
        }
        // Revalidare completă pe fiecare hop — inclusiv DNS la următoarea
        // iterație. Un redirect spre privat moare aici, înainte de cerere.
        current = validatePublicUrl(new URL(location, current).href);
        continue;
      }
      if (res.status < 200 || res.status >= 300) {
        await cancelBody(res);
        throw new Error(`HTTP ${res.status} la ${current.href}`);
      }
      const contentType = (res.headers.get("content-type") ?? "").toLowerCase();
      const { bytes, truncated } = await Promise.race([readBodyLimited(res, o.maxBytes), timeout]);
      return { finalUrl: current.href, contentType, bodyText: decodeBytes(bytes, contentType), truncated };
    } finally {
      clearTimeout(timer);
    }
  }
}

// ---------------------------------------------------------------------------
// HTML → text
// ---------------------------------------------------------------------------

const NAMED_ENTITIES: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  copy: "©", reg: "®", trade: "™", hellip: "…", mdash: "—", ndash: "–",
  lsquo: "‘", rsquo: "’", ldquo: "“", rdquo: "”", laquo: "«", raquo: "»",
  deg: "°", middot: "·", bull: "•", euro: "€", pound: "£", yen: "¥", cent: "¢",
  sect: "§", para: "¶", times: "×", divide: "÷", plusmn: "±", micro: "µ",
  szlig: "ß", agrave: "à", aacute: "á", acirc: "â", Acirc: "Â", atilde: "ã",
  auml: "ä", Auml: "Ä", aring: "å", aelig: "æ", ccedil: "ç", egrave: "è",
  eacute: "é", ecirc: "ê", euml: "ë", igrave: "ì", iacute: "í", icirc: "î",
  Icirc: "Î", iuml: "ï", ntilde: "ñ", ograve: "ò", oacute: "ó", ocirc: "ô",
  ouml: "ö", Ouml: "Ö", oslash: "ø", ugrave: "ù", uacute: "ú", ucirc: "û",
  uuml: "ü", Uuml: "Ü", yacute: "ý", yuml: "ÿ",
  abreve: "ă", Abreve: "Ă", scedil: "ş", Scedil: "Ş", tcedil: "ţ", Tcedil: "Ţ",
  scomma: "ș", Scomma: "Ș", tcomma: "ț", Tcomma: "Ț",
};

export function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z][a-zA-Z0-9]+);/g, (whole, body: string) => {
    if (body.startsWith("#x") || body.startsWith("#X")) {
      const n = parseInt(body.slice(2), 16);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
    }
    if (body.startsWith("#")) {
      const n = parseInt(body.slice(1), 10);
      return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : whole;
    }
    return NAMED_ENTITIES[body] ?? whole;
  });
}

function stripTags(html: string): string {
  return html.replace(/<[^>]*>/g, " ");
}

function cleanInline(html: string): string {
  return decodeEntities(stripTags(html)).replace(/\s+/g, " ").trim();
}

/** Extrage titlu + text lizibil din HTML. Pur, fără rețea. */
export function htmlToText(html: string): { title: string; text: string } {
  const title = cleanInline(/<title[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1] ?? "");
  let body = html
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<(script|style|noscript|svg|iframe|template|head)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, "\n- ")
    .replace(/<\/(p|div|li|h[1-6]|tr|section|article|header|footer|blockquote|pre|ul|ol|table|figure|figcaption|main|nav|aside|form|fieldset)>/gi, "\n")
    .replace(/<\/(td|th)>/gi, "  ");
  body = decodeEntities(stripTags(body));
  const text = body
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .filter((line) => line !== "")
    .join("\n");
  return { title, text };
}

// ---------------------------------------------------------------------------
// API public: webFetch + webSearch
// ---------------------------------------------------------------------------

const ALLOWED_CONTENT_TYPES = [
  "text/html", "application/xhtml+xml", "text/plain", "text/markdown", "application/json",
];

/**
 * Fetch read-only al unei pagini publice. Aruncă WebGateError la refuz de
 * poartă (SSRF/redirect privat/DNS privat), Error la HTTP/timeout/tip
 * neacceptat.
 */
export async function webFetch(url: string, opts: WebOpts = {}): Promise<WebFetchResult> {
  const r = await guardedGet(url, resolveOpts(opts, WEB_LIMITS.maxBytes.default));
  const ct = r.contentType.split(";")[0]?.trim() ?? "";
  if (ct !== "" && !ALLOWED_CONTENT_TYPES.includes(ct)) {
    throw new Error(`Tip de conținut neacceptat (${ct}) la ${r.finalUrl}`);
  }
  const looksHtml = ct === "text/html" || ct === "application/xhtml+xml"
    || (ct === "" && /^\s*(<!doctype|<html[\s>])/i.test(r.bodyText));
  if (looksHtml) {
    const { title, text } = htmlToText(r.bodyText);
    return { url: r.finalUrl, title, text, truncated: r.truncated };
  }
  return { url: r.finalUrl, title: "", text: r.bodyText.replace(/\r\n/g, "\n").trim(), truncated: r.truncated };
}

function attrValue(attrs: string, name: string): string | null {
  const m = new RegExp(`${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(attrs);
  return m?.[1] ?? m?.[2] ?? null;
}

/** href DuckDuckGo → URL real (parametrul uddg), sau null pentru reclame/interne. */
function resolveDdgHref(href: string): string | null {
  const decoded = decodeEntities(href);
  let parsed: URL;
  try {
    parsed = new URL(decoded.startsWith("//") ? `https:${decoded}` : decoded, "https://html.duckduckgo.com/");
  } catch {
    return null;
  }
  if (parsed.hostname === "duckduckgo.com" || parsed.hostname.endsWith(".duckduckgo.com")) {
    return parsed.searchParams.get("uddg"); // null la reclame (/y.js) și linkuri interne
  }
  return parsed.href;
}

function parseDuckDuckGo(html: string, maxResults: number): WebSearchResult[] {
  interface Anchor { index: number; href: string | null; inner: string }
  const titles: Anchor[] = [];
  const snippets: Anchor[] = [];
  for (const m of html.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)) {
    const cls = attrValue(m[1] ?? "", "class") ?? "";
    const anchor: Anchor = { index: m.index ?? 0, href: attrValue(m[1] ?? "", "href"), inner: m[2] ?? "" };
    if (/\b(result__a|result-link)\b/.test(cls)) titles.push(anchor);
    else if (/\b(result__snippet|result-snippet)\b/.test(cls)) snippets.push(anchor);
  }
  const results: WebSearchResult[] = [];
  for (let i = 0; i < titles.length && results.length < maxResults; i++) {
    const a = titles[i];
    if (!a?.href) continue;
    const url = resolveDdgHref(a.href);
    if (!url) continue;
    try {
      validatePublicUrl(url); // rezultatele spre privat nu se întorc deloc
    } catch {
      continue;
    }
    const title = cleanInline(a.inner);
    if (title === "") continue;
    const nextTitleAt = titles[i + 1]?.index ?? Number.POSITIVE_INFINITY;
    const snippet = snippets.find((s) => s.index > a.index && s.index < nextTitleAt);
    results.push({ title, url, snippet: snippet ? cleanInline(snippet.inner) : "" });
  }
  return results;
}

/**
 * Căutare web read-only prin DuckDuckGo HTML (fără cheie). Întoarce max 5
 * rezultate {title, url, snippet}; listă goală dacă DDG nu dă rezultate
 * parsabile (ex. pagină anti-bot) — nu aruncă pentru asta.
 */
export async function webSearch(query: string, opts: WebSearchOpts = {}): Promise<WebSearchResult[]> {
  const q = query.trim().slice(0, 300);
  if (q === "") throw new Error("Query de căutare gol");
  const maxResults = numClamp(opts.maxResults, WEB_LIMITS.maxResults.default, 1, WEB_LIMITS.maxResults.max);
  const url = `https://html.duckduckgo.com/html/?q=${encodeURIComponent(q)}`;
  const r = await guardedGet(url, resolveOpts(opts, WEB_LIMITS.maxBytes.searchDefault));
  return parseDuckDuckGo(r.bodyText, maxResults);
}
/** True pentru hostname loopback textual (localhost / *.localhost). */
export function isLoopbackHostname(hostname: string): boolean {
  const h = hostname.trim().toLowerCase().replace(/\.$/, "");
  return h === "localhost" || h.endsWith(".localhost");
}
