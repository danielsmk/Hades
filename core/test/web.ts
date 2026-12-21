#!/usr/bin/env bun
/**
 * Web read-only cu poartă — teste offline, fetch + DNS false.
 * Nicio cerere reală: fiecare test injectează fetchFn și resolveDns.
 */
import {
  WebGateError, htmlToText, isPublicIp, pinnedTransport, validatePublicUrl,
  webFetch, webSearch,
  type FetchLike, type PinnedRequest, type WebRequestInit, type WebResponseLike,
} from "../src/web.ts";

let passed = 0, failed = 0;
function check(name: string, cond: boolean, detail = "") {
  if (cond) { passed++; console.log(`  ✓ ${name}`); }
  else { failed++; console.log(`  ✗ ${name} ${detail}`); }
}

async function checkRejects(name: string, fn: () => Promise<unknown>, pattern?: RegExp, gate = false) {
  try {
    await fn();
    check(name, false, "(nu a aruncat)");
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    check(name, (!pattern || pattern.test(msg)) && (!gate || e instanceof WebGateError), `(${msg})`);
  }
}

function fakeResponse(status: number, body: string, headers: Record<string, string> = {}): WebResponseLike {
  const map = new Map(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  if (!map.has("content-type")) map.set("content-type", "text/html; charset=utf-8");
  return {
    status,
    headers: { get: (n: string) => map.get(n.toLowerCase()) ?? null },
    body: null,
    text: async () => body,
  };
}

const publicDns = async (_host: string): Promise<string[]> => ["93.184.216.34"];
const HTML = (title: string, inner: string) =>
  `<!doctype html><html><head><title>${title}</title><style>.x{color:red}</style></head><body>${inner}</body></html>`;

// --- validatePublicUrl: acceptă public, respinge SSRF -----------------------
check("URL public https acceptat", validatePublicUrl("https://example.com/pagina?q=1").hostname === "example.com");
check("URL public http acceptat", validatePublicUrl("http://sub.example.co.uk/").protocol === "http:");

const REJECTED = [
  "http://127.0.0.1/", // loopback
  "http://127.0.0.1:8890/status", // loopback + port
  "https://100.64.0.1/", // tailnet (CGNAT 100.64/10)
  "http://192.168.1.1/admin", // privat
  "http://10.0.0.5/", // privat
  "http://172.16.0.1/", // privat
  "http://169.254.169.254/latest/meta-data/", // link-local / metadata
  "http://0.0.0.0/", // nespecificat
  "http://localhost/",
  "http://sub.localhost/",
  "http://[::1]/",
  "http://[::ffff:127.0.0.1]/", // v4-mapped loopback
  "http://[fe80::1]/", // link-local v6
  "http://[fd00::1]/", // ULA
  "http://0x7f.1/", // loopback obfuscat (normalizat de parser)
  "http://2130706433/", // loopback ca întreg
  "file:///etc/passwd",
  "ftp://example.com/",
  "https://user:parola@example.com/", // credențiale în URL
  "https://example.com:8443/", // port în afara 80/443
  "http://nas/", // nume intranet, un singur label
  "http://printer.local/", // mDNS
  "nu-e-url",
];
for (const bad of REJECTED) {
  let threwGate = false;
  try { validatePublicUrl(bad); } catch (e) { threwGate = e instanceof WebGateError; }
  check(`respins: ${bad}`, threwGate);
}

// --- isPublicIp --------------------------------------------------------------
check("8.8.8.8 public", isPublicIp("8.8.8.8"));
check("100.64.0.1 CGNAT nepublic", !isPublicIp("100.64.0.1"));
check("100.128.0.1 în afara /10, public", isPublicIp("100.128.0.1"));
check("172.31.255.255 privat", !isPublicIp("172.31.255.255"));
check("172.32.0.1 public", isPublicIp("172.32.0.1"));
check("::ffff:8.8.8.8 mapped public", isPublicIp("::ffff:8.8.8.8"));
check("::ffff:100.64.0.1 mapped tailnet nepublic", !isPublicIp("::ffff:100.64.0.1"));
check("2606:4700:4700::1111 public", isPublicIp("2606:4700:4700::1111"));
check("gunoi nepublic", !isPublicIp("nu-e-ip"));

// --- htmlToText --------------------------------------------------------------
{
  const { title, text } = htmlToText(HTML("Titlu &amp; test",
    `<script>alert("x")</script><h1>Salut</h1><p>Primul &abreve; &#259; paragraf.</p><ul><li>unu</li><li>doi</li></ul>`));
  check("titlu extras + entități", title === "Titlu & test", `(${title})`);
  check("script eliminat", !text.includes("alert"));
  check("entități RO decodate", text.includes("Primul ă ă paragraf."), `(${text})`);
  check("listă pe rânduri", text.includes("- unu") && text.includes("- doi"));
}

// --- webFetch: SSRF respins înainte de orice cerere --------------------------
{
  let calls = 0;
  const fetchFn: FetchLike = async () => { calls++; return fakeResponse(200, HTML("x", "y")); };
  await checkRejects("fetch 127.0.0.1 respins", () => webFetch("http://127.0.0.1/", { fetchFn, resolveDns: publicDns }), undefined, true);
  await checkRejects("fetch tailnet 100.64.0.1 respins", () => webFetch("https://100.64.0.1/", { fetchFn, resolveDns: publicDns }), undefined, true);
  await checkRejects("fetch localhost respins", () => webFetch("http://localhost/", { fetchFn, resolveDns: publicDns }), undefined, true);
  check("nicio cerere făcută pentru SSRF", calls === 0, `(calls=${calls})`);
}

// --- webFetch: DNS rebinding (nume public → IP privat) -----------------------
{
  let calls = 0;
  const fetchFn: FetchLike = async () => { calls++; return fakeResponse(200, HTML("x", "y")); };
  await checkRejects("rebinding spre 127.0.0.1 respins",
    () => webFetch("https://evil.example.com/", { fetchFn, resolveDns: async () => ["127.0.0.1"] }),
    /nepublic/, true);
  await checkRejects("rebinding mixt (public + privat) respins",
    () => webFetch("https://evil.example.com/", { fetchFn, resolveDns: async () => ["93.184.216.34", "10.0.0.1"] }),
    /nepublic/, true);
  await checkRejects("DNS gol = fail-closed",
    () => webFetch("https://evil.example.com/", { fetchFn, resolveDns: async () => [] }),
    /fail-closed/, true);
  check("nicio cerere făcută pentru rebinding", calls === 0, `(calls=${calls})`);
}
{
  // dnsCheck:false = opt-in explicit pentru mediu proxy + DNS fake-IP;
  // verificările pe literal rămân active și atunci.
  const fetchFn: FetchLike = async () => fakeResponse(200, HTML("OK", "<p>merge</p>"));
  const r = await webFetch("https://example.com/", {
    fetchFn, resolveDns: async () => ["198.18.153.141"], dnsCheck: false,
  });
  check("dnsCheck:false lasă fetch-ul să treacă (mediu fake-IP)", r.title === "OK");
  await checkRejects("dnsCheck:false nu deschide literalul privat",
    () => webFetch("http://127.0.0.1/", { fetchFn, dnsCheck: false }), undefined, true);
}

// --- webFetch: redirect spre privat respins, redirect ok urmat ---------------
{
  const seen: string[] = [];
  const fetchFn: FetchLike = async (url) => {
    seen.push(url);
    return fakeResponse(302, "", { location: "http://192.168.1.1/admin" });
  };
  await checkRejects("redirect spre 192.168.x respins",
    () => webFetch("https://example.com/", { fetchFn, resolveDns: publicDns }), /nepublic/, true);
  check("redirectul privat nu a fost cerut", seen.length === 1, `(${seen.join(",")})`);
}
{
  const fetchFn: FetchLike = async (url) =>
    url.endsWith("/vechi")
      ? fakeResponse(301, "", { location: "/nou" })
      : fakeResponse(200, HTML("Nou", "<p>Conținut nou</p>"));
  const r = await webFetch("https://example.com/vechi", { fetchFn, resolveDns: publicDns });
  check("redirect relativ urmat, URL final citat", r.url === "https://example.com/nou" && r.title === "Nou" && r.text.includes("Conținut nou"));
}
{
  let calls = 0;
  const fetchFn: FetchLike = async () => { calls++; return fakeResponse(302, "", { location: "/bucla" }); };
  await checkRejects("buclă de redirecturi oprită",
    () => webFetch("https://example.com/bucla", { fetchFn, resolveDns: publicDns }), /redirecturi/);
  check("max 3 redirecturi urmate (4 cereri)", calls === 4, `(calls=${calls})`);
}

// --- webFetch: text extras, trunchiere, limite --------------------------------
{
  const fetchFn: FetchLike = async (_url, init: WebRequestInit) => {
    check("doar GET, redirect manual, fără auth",
      init.method === "GET" && init.redirect === "manual" && !("authorization" in init.headers) && !("cookie" in init.headers));
    return fakeResponse(200, HTML("Pagina", "<p>Text &lt;curat&gt; aici.</p>"));
  };
  const r = await webFetch("https://example.com/", { fetchFn, resolveDns: publicDns });
  check("fetch text extras", r.text === "Text <curat> aici." && r.truncated === false, `(${r.text})`);
}
{
  const long = HTML("Lung", `<p>${"a".repeat(5000)}</p>`);
  const fetchFn: FetchLike = async () => fakeResponse(200, long);
  const r = await webFetch("https://example.com/", { fetchFn, resolveDns: publicDns, maxBytes: 1024 });
  check("trunchiere la maxBytes semnalată", r.truncated === true && r.text.length <= 1024, `(len=${r.text.length})`);
}
{
  // Corp stream-uit: limita se aplică la citire, nu după.
  const chunk = new TextEncoder().encode("x".repeat(600));
  const fetchFn: FetchLike = async () => ({
    status: 200,
    headers: { get: (n: string) => (n.toLowerCase() === "content-type" ? "text/plain" : null) },
    body: new ReadableStream<Uint8Array>({
      start(c) { c.enqueue(chunk); c.enqueue(chunk); c.enqueue(chunk); c.close(); },
    }),
    text: async () => { throw new Error("nu trebuie folosit"); },
  });
  const r = await webFetch("https://example.com/", { fetchFn, resolveDns: publicDns, maxBytes: 1024 });
  check("stream trunchiat la limită", r.truncated === true && r.text.length === 1024, `(len=${r.text.length})`);
}
await checkRejects("HTTP 404 aruncă",
  () => webFetch("https://example.com/lipsa", { fetchFn: async () => fakeResponse(404, "nope"), resolveDns: publicDns }), /404/);
await checkRejects("content-type imagine respins",
  () => webFetch("https://example.com/img", {
    fetchFn: async () => fakeResponse(200, "binar", { "content-type": "image/png" }),
    resolveDns: publicDns,
  }), /neacceptat/);
await checkRejects("timeout aruncă",
  () => webFetch("https://example.com/lent", {
    fetchFn: () => new Promise<WebResponseLike>(() => { /* niciodată */ }),
    resolveDns: publicDns, timeoutMs: 100,
  }), /Timeout/);

// --- webSearch: parsare DDG, reclame + privat aruncate, max 5 -----------------
{
  const ddgResult = (title: string, target: string, snippet: string) =>
    `<div class="result"><a class="result__a" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(target)}&amp;rut=abc">${title}</a>` +
    `<a class="result__snippet" href="//duckduckgo.com/l/?uddg=${encodeURIComponent(target)}">${snippet}</a></div>`;
  const page = `<html><body>` +
    `<div class="result result--ad"><a class="result__a" href="//duckduckgo.com/y.js?ad=1">Reclamă</a></div>` +
    ddgResult("Privat", "http://192.168.1.1/secret", "nu trebuie să apară") +
    ddgResult("Primul &amp; rezultat", "https://example.com/unu", "Snippet <b>unu</b> aici") +
    ddgResult("Al doilea", "https://example.org/doi", "Snippet doi") +
    ddgResult("Al treilea", "https://example.net/trei", "Snippet trei") +
    ddgResult("Al patrulea", "https://example.com/patru", "Snippet patru") +
    ddgResult("Al cincilea", "https://example.com/cinci", "Snippet cinci") +
    ddgResult("Al șaselea", "https://example.com/sase", "Snippet șase") +
    `</body></html>`;
  let requested = "";
  const fetchFn: FetchLike = async (url) => { requested = url; return fakeResponse(200, page); };
  const results = await webSearch("test căutare", { fetchFn, resolveDns: publicDns });
  check("search cere DDG HTML cu query encodat",
    requested.startsWith("https://html.duckduckgo.com/html/?q=") && requested.includes(encodeURIComponent("test căutare")),
    `(${requested})`);
  check("search max 5 rezultate", results.length === 5, `(n=${results.length})`);
  check("search primul rezultat parsat (titlu/url/snippet)",
    results[0]?.title === "Primul & rezultat" && results[0]?.url === "https://example.com/unu"
      && results[0]?.snippet === "Snippet unu aici",
    `(${JSON.stringify(results[0])})`);
  check("reclamă + rezultat privat aruncate, al 6-lea tăiat de plafon",
    results.every((r) => !r.url.includes("192.168") && !r.url.includes("duckduckgo") && r.title !== "Al șaselea"));
  const few = await webSearch("test", { fetchFn, resolveDns: publicDns, maxResults: 2 });
  check("maxResults respectat", few.length === 2);
}
await checkRejects("query gol aruncă", () => webSearch("   ", { fetchFn: async () => fakeResponse(200, ""), resolveDns: publicDns }), /gol/);

// --- Fix Gimi 5: rebinding public→privat închis la conexiune -----------------
// Resolverul răspunde public la validare și ar răspunde privat la o a doua
// rezoluție (cea pe care fetch-ul vechi o făcea la conectare). Transportul
// observat trebuie să primească DOAR IP-ul public validat, o singură
// rezoluție per cerere, 0 conexiuni spre privat în 100 de încercări.
{
  const PRIVATES = ["127.0.0.1", "10.0.0.5", "192.168.1.1", "172.16.0.9",
    "100.64.0.1", "169.254.169.254", "::1", "fd00::1", "0.0.0.0"];
  let resolverCalls = 0;
  let privateConnects = 0;
  let pinnedPublic = 0;
  let hostPreserved = 0;
  for (let i = 0; i < 100; i++) {
    let callsThisRun = 0;
    const resolveDns = async (_host: string): Promise<string[]> => {
      resolverCalls++;
      callsThisRun++;
      // Prima rezoluție (validare): public. Orice alta (conectare, în
      // lumea veche): privat — rebinding clasic cu TTL 0.
      return callsThisRun === 1 ? ["93.184.216.34"] : [PRIVATES[i % PRIVATES.length]!];
    };
    const transportFn = async (req: PinnedRequest): Promise<WebResponseLike> => {
      if (!isPublicIp(req.ip)) privateConnects++;
      else if (req.ip === "93.184.216.34") pinnedPublic++;
      if (req.url.hostname === "evil.example.com") hostPreserved++;
      return fakeResponse(200, HTML("Pinat", "<p>ok</p>"));
    };
    const r = await webFetch("https://evil.example.com/", { resolveDns, transportFn });
    if (r.title !== "Pinat") check(`rebinding run ${i} răspuns`, false, r.title);
  }
  check("rebinding 100/100: conexiunea pinată pe IP-ul public validat", pinnedPublic === 100, `(pinned=${pinnedPublic})`);
  check("rebinding 100/100: 0 conexiuni spre IP privat", privateConnects === 0, `(private=${privateConnects})`);
  check("rebinding 100/100: o singură rezoluție per cerere (fără a doua la conectare)",
    resolverCalls === 100, `(resolverCalls=${resolverCalls})`);
  check("rebinding 100/100: hostname păstrat pentru Host/SNI", hostPreserved === 100);
}
{
  // Redirect: hopul nou e rezolvat+pinat separat; hop spre gazdă care
  // rezolvă privat moare înainte de transport.
  const seenIps: string[] = [];
  const transportFn = async (req: PinnedRequest): Promise<WebResponseLike> => {
    seenIps.push(`${req.url.hostname}@${req.ip}`);
    return req.url.hostname === "example.com"
      ? fakeResponse(302, "", { location: "https://cdn.example.net/pagina" })
      : fakeResponse(200, HTML("CDN", "<p>final</p>"));
  };
  const resolveDns = async (host: string): Promise<string[]> =>
    host === "example.com" ? ["93.184.216.34"] : ["151.101.1.69"];
  const r = await webFetch("https://example.com/", { resolveDns, transportFn });
  check("redirect pinat per hop pe IP-ul validat al fiecărei gazde",
    r.title === "CDN" && seenIps.join(",") === "example.com@93.184.216.34,cdn.example.net@151.101.1.69",
    seenIps.join(","));

  let transportCalls = 0;
  const evilTransport = async (req: PinnedRequest): Promise<WebResponseLike> => {
    transportCalls++;
    return fakeResponse(302, "", { location: "https://rebind.example.net/" });
  };
  let hop = 0;
  const evilDns = async (_host: string): Promise<string[]> =>
    (++hop === 1 ? ["93.184.216.34"] : ["127.0.0.1"]);
  await checkRejects("redirect spre gazdă care rezolvă privat respins înainte de transport",
    () => webFetch("https://example.com/", { resolveDns: evilDns, transportFn: evilTransport }),
    /nepublic/, true);
  check("transportul a văzut doar primul hop", transportCalls === 1, `(calls=${transportCalls})`);
}
{
  // Mai multe IP-uri validate: fallback pe următorul la eroare de conectare,
  // toate publice prin construcție.
  const tried: string[] = [];
  const transportFn = async (req: PinnedRequest): Promise<WebResponseLike> => {
    tried.push(req.ip);
    if (req.ip === "93.184.216.34") throw new Error("connect ECONNREFUSED");
    return fakeResponse(200, HTML("Al doilea", "<p>ok</p>"));
  };
  const r = await webFetch("https://example.com/", {
    resolveDns: async () => ["93.184.216.34", "93.184.216.35"], transportFn,
  });
  check("fallback pe al doilea IP validat la refuz de conectare",
    r.title === "Al doilea" && tried.join(",") === "93.184.216.34,93.184.216.35", tried.join(","));
}

// --- Transport pinat real pe socket local (HTTP + TLS/SNI) -------------------
// Direct pe pinnedTransport (poarta de validare e testată mai sus): aici se
// dovedește că socketul merge la IP, Host/SNI rămân numele, chunked se
// decodează și certificatul e verificat contra numelui.
{
  const httpSpec: string = "node:http";
  const http = (await import(httpSpec)) as any;
  let seenHost = "";
  const server = http.createServer((req: any, res: any) => {
    seenHost = String(req.headers.host ?? "");
    if (req.url === "/chunked") {
      res.writeHead(200, { "content-type": "text/plain" });
      res.write("bucata-unu-");
      res.write("bucata-doi");
      res.end();
    } else if (req.url === "/gzip") {
      res.writeHead(200, { "content-type": "text/plain", "content-encoding": "gzip", "content-length": "4" });
      res.end("xxxx");
    } else if (req.url === "/redirect") {
      res.writeHead(302, { location: "/chunked", "content-length": "0" });
      res.end();
    } else {
      const body = "corp cu lungime fixă";
      res.writeHead(200, { "content-type": "text/plain", "content-length": String(Buffer.byteLength(body)) });
      res.end(body);
    }
  });
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", res));
  const port = server.address().port as number;
  const signal = new AbortController().signal;
  try {
    const r1 = await pinnedTransport({
      url: new URL(`http://example.com:${port}/fix`), ip: "127.0.0.1", headers: {}, signal,
    });
    check("socket pinat HTTP: status + corp content-length",
      r1.status === 200 && (await r1.text()) === "corp cu lungime fixă");
    check("socket pinat HTTP: Host = numele, nu IP-ul", seenHost === `example.com:${port}`, `(${seenHost})`);
    const r2 = await pinnedTransport({
      url: new URL(`http://example.com:${port}/chunked`), ip: "127.0.0.1", headers: {}, signal,
    });
    check("socket pinat HTTP: chunked decodat", (await r2.text()) === "bucata-unu-bucata-doi");
    const r3 = await pinnedTransport({
      url: new URL(`http://example.com:${port}/redirect`), ip: "127.0.0.1", headers: {}, signal,
    });
    check("socket pinat HTTP: redirect întors ca atare (manual sus)",
      r3.status === 302 && r3.headers.get("location") === "/chunked");
    await checkRejects("socket pinat HTTP: gzip nesolicitat respins cinstit",
      () => pinnedTransport({
        url: new URL(`http://example.com:${port}/gzip`), ip: "127.0.0.1", headers: {}, signal,
      }), /content-encoding/);
  } finally {
    server.close();
  }
}
{
  const tlsSpec: string = "node:tls";
  const tls = (await import(tlsSpec)) as any;
  // Certificat de test auto-semnat pentru example.com (fixture, fără valoare).
  const TEST_CERT = `-----BEGIN CERTIFICATE-----
MIIDJTCCAg2gAwIBAgIUAaZ/00E31es7JgCdmDyThDY/yswwDQYJKoZIhvcNAQEL
BQAwFjEUMBIGA1UEAwwLZXhhbXBsZS5jb20wHhcNMjYxMjIwMTgwODI3WhcNMzYx
MjE3MTgwODI3WjAWMRQwEgYDVQQDDAtleGFtcGxlLmNvbTCCASIwDQYJKoZIhvcN
AQEBBQADggEPADCCAQoCggEBAPXTGXTPrRK5xX5L7cspHmvZImIo0IquqHVllE1s
XSZCcntlg05n9vJPzFRiZTrsfYSPc3PJvvc0Luz3bxLWFacaUNYL/qKS13FJ4tNS
xQnZLWuPcw8/JxaWOIQYRk3ar2YiEsivKeoXjBAWE64SExBhjqFN8GP12jzG2sFp
mSx/+Kcyg7KIDjSe+rZfD21ffrZt7WguG2Om8dnxdSh9tvAI8l96u2RhszDubw5l
MlENEvxS8Xd9BOjqW9XcW1Ps5B7YTv0yTbE9JJikOUdUQ76Qa8tbxgtwxZQ4s+X2
TYPH6VwXBtGxjbxPjV6ybvhMZ5yXv7xGSfzK73PkmutbtYcCAwEAAaNrMGkwHQYD
VR0OBBYEFB6+DEEaucUBfapwIa1fqWkTsggmMB8GA1UdIwQYMBaAFB6+DEEaucUB
fapwIa1fqWkTsggmMA8GA1UdEwEB/wQFMAMBAf8wFgYDVR0RBA8wDYILZXhhbXBs
ZS5jb20wDQYJKoZIhvcNAQELBQADggEBAMkm9MEExeBZ+UljrQYef2lJIBBUQVUz
yV4GnRxdbYtSUZWwQAGhHcvT7sefFzVdYxCXNesy/DgECcOenysKoyGhHPCjBkGC
pKeRR7uaV3gScSUausyN8qjPO64DihbxYOqBmuEsOpcnYS3368Tn9cOf+YinZMRz
RsomuFXw0cqvOT0chZD2YTANS2pOIJz8UCi5OSExm1y5qW+5zGCsIfu5BKoj+Z15
ImYl/m++SwgabE87et/hU6DAsCSW6WauJ8E60mLq83OvN7a3lYpeXVDI1CCEDGLc
etVkYT1rgWMbyHKpnwhvnsu++ZQhffSqVCPvCXFCd6ee4oQZJv4qkTc=
-----END CERTIFICATE-----`;
  const TEST_KEY = `-----BEGIN PRIVATE KEY-----
MIIEvQIBADANBgkqhkiG9w0BAQEFAASCBKcwggSjAgEAAoIBAQD10xl0z60SucV+
S+3LKR5r2SJiKNCKrqh1ZZRNbF0mQnJ7ZYNOZ/byT8xUYmU67H2Ej3Nzyb73NC7s
928S1hWnGlDWC/6iktdxSeLTUsUJ2S1rj3MPPycWljiEGEZN2q9mIhLIrynqF4wQ
FhOuEhMQYY6hTfBj9do8xtrBaZksf/inMoOyiA40nvq2Xw9tX362be1oLhtjpvHZ
8XUofbbwCPJfertkYbMw7m8OZTJRDRL8UvF3fQTo6lvV3FtT7OQe2E79Mk2xPSSY
pDlHVEO+kGvLW8YLcMWUOLPl9k2Dx+lcFwbRsY28T41esm74TGecl7+8Rkn8yu9z
5JrrW7WHAgMBAAECggEAAt2Nk1bt0HdsCUYzu8EEctWGC0tNNwHE51siRDNX9A1J
zeiQzTGG53TkPX2SIYJ9MzYEANy7z1cn4Skbxv0TJWVu6xM/JYmPXcUOEgdAwAO1
tOZVz17m3mJRdecCP+2lb1UgM+1fWX1q63jMHzcbb1pgVppLnh/RBezE55b4mOZi
2DgsM7Hbegjb45NFb+B8JVIIGDFeFvr6TkXNWMkDgTvfw6Y6ICli5eCu5BXzR6sx
bIxNF5cBIFd/qHtLVHIKhO41rlEvAwpul8TpSmRAm/KXhB3vTqxBsWdsHKhcd76I
7kUYoAr5RwwkSIQqT1NrNZY2p1hK2piahHWgS8Z4IQKBgQD65zs2aRCdtKRhJtsP
3mwOnst4PY4Nwip8/X4R5dyY2ABZDygpnHKmVZnGHGglTOggqkwP9iqsC8o4ojUb
Rz04frokH8xw71EOY+g4rnx42gt8CswkVuvz90J7yKQ6bNG92vxx/XinezMg1SvE
vlHL2a6vKfUhJ/LDtBOT0Ru95wKBgQD60XUvmjVLJb7tk1byINh6VJzu1PgwLJT9
vczGLyTctl2fJXqwxKBmK7rZqVjFt7NQMKfm7Wj9hqxVSIq1l8COsiMVvnIUT4BB
m2uUclCZcd5Hh2S3EXdpVxOhuBo8m6Pp42CzzdJwn6m6waBVzkKfEA816q81/GbR
XkBdvM8XYQKBgAHcUR4YLV1eB5II3bsCZT6+grfDjRghBnuizZqIX9hqUaZXbG7S
kC8Xl2pWr5cHOPl1CddcdfiMpdVBrq8jGhsfJXY7HiMAQ1Od/gzdjmK/CzLCSb1D
P8CxZrbQSBd+0xdbVl/qB0kGqtxleEufNbATTy5RW1YBm9VDspl4BYKlAoGBAKkW
DY8iwWzArH8SxhmC5Q1K/2TOs+YeF+8bRfIRFCOq2WCRbq2+UHewYU2dKZhY6AxW
UMqQIChR4tm3hrM283v/QUHGWrewhME12od/rTBUoEnOT6pOnxanujdamm1ja1Qg
ki+EwKpmKJEbOVC/NRBwTiDF7opRdqsMhA3tXBrhAoGALxBjg0okGpGhbQ6dxDQ0
tGu0La1rtxuW+GKfTaB/1Urao7ZQp0Pz1c0XB1W9LFv71/y1sx+fP5vFzHaEw3cj
7k19BYL+/GQLDpGOMoyAaOtrSrRnCT0ENsnkCjHMiAfjw+LTNM6En7FqZNgCAqxV
JhtsbZeSdv95VDgYFN3rw9s=
-----END PRIVATE KEY-----`;
  let seenSni = "";
  const server = tls.createServer({ cert: TEST_CERT, key: TEST_KEY }, (socket: any) => {
    seenSni = String(socket.servername ?? "");
    socket.on("data", () => {
      const body = "tls pinat ok";
      socket.end(`HTTP/1.1 200 OK\r\ncontent-type: text/plain\r\ncontent-length: ${body.length}\r\nconnection: close\r\n\r\n${body}`);
    });
  });
  await new Promise<void>((res) => server.listen(0, "127.0.0.1", res));
  const port = server.address().port as number;
  const signal = new AbortController().signal;
  try {
    const r = await pinnedTransport(
      { url: new URL(`https://example.com:${port}/`), ip: "127.0.0.1", headers: {}, signal },
      { ca: TEST_CERT },
    );
    check("socket pinat TLS: corp primit prin IP pinat", (await r.text()) === "tls pinat ok");
    check("socket pinat TLS: SNI = hostname, nu IP", seenSni === "example.com", `(${seenSni})`);
    // Fără CA de test, certificatul auto-semnat trebuie respins: verificarea
    // contra numelui e activă, pinning-ul nu o ocolește.
    await checkRejects("socket pinat TLS: certificat neverificat respins",
      () => pinnedTransport({
        url: new URL(`https://example.com:${port}/`), ip: "127.0.0.1", headers: {}, signal,
      }), /cert|self.signed|unable/i);
  } finally {
    server.close();
  }
}

console.log(failed === 0 ? `WEB PASS (${passed}/${passed + failed})` : `WEB FAIL (${passed} ok, ${failed} eșuate)`);
process.exit(failed === 0 ? 0 : 1);
