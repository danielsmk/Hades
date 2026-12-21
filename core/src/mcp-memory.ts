/**
 * MCP stdio pentru MemoryHub — pi (și orice client MCP) ca client real al
 * memoriei comune. Zero dependențe: JSON-RPC 2.0 pe stdin/stdout, vorbind
 * HTTP cu core-ul, autentificat cu tokenul device-ului (fișier 0600).
 * Proposal-first: memory_propose creează propunere, niciodată scriere
 * directă. Tier-ul derivă din scope-ul tokenului (pi = cloud → confidential
 * rămâne withheld).
 *
 * Rulare: bun run src/mcp-memory.ts --url http://<tailnet-ip>:8890 \
 *          --token-file ~/.config/hades/pi-token
 */
import { readFileSync } from "node:fs";

const args = process.argv.slice(2);
const argOf = (name: string, fallback: string) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1]! : fallback;
};
const BASE = (process.env.HADES_CORE_URL ?? argOf("--url", "http://127.0.0.1:8890")).replace(/\/$/, "");
const TOKEN_FILE = process.env.HADES_TOKEN_FILE ?? argOf("--token-file", "");
const token = process.env.HADES_TOKEN
  ?? (TOKEN_FILE ? readFileSync(TOKEN_FILE.replace(/^~/, process.env.HOME ?? ""), "utf8").trim() : "");

async function api(path: string, init: RequestInit = {}): Promise<unknown> {
  const r = await fetch(BASE + path, {
    ...init,
    headers: { "content-type": "application/json", "X-Hades-Token": token,
      ...(init.headers ?? {}) },
  });
  const body = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`core ${r.status}: ${JSON.stringify(body).slice(0, 300)}`);
  return body;
}

const TOOLS = [
  {
    name: "memory_recall",
    description: "Caută în memoria comună Hades (proposal-first, tier respectat). " +
      "Întoarce hit-uri cu text, sursă și scor. Folosește pentru fapte despre Lord/proiecte.",
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "Întrebarea sau cuvintele-cheie, în română" },
        namespace: { type: "string", description: "Opțional: fact|preference|decision|constraint|procedure|gotcha|episodic" },
      },
      required: ["query"],
    },
  },
  {
    name: "memory_propose",
    description: "Propune un fapt pentru memoria comună. NU scrie direct: creează o " +
      "propunere pending pe care Lord o aprobă prin poarta cu digest.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: "Faptul, o propoziție clară în română" },
        type: { type: "string", description: "fact|preference|decision|constraint|procedure|gotcha" },
        tier: { type: "string", description: "internal (implicit) | confidential" },
      },
      required: ["text"],
    },
  },
  {
    name: "memory_manifest",
    description: "Handshake MemoryHub: contract, namespaces, capabilities, health, permisiunile clientului.",
    inputSchema: { type: "object", properties: {} },
  },
];

async function callTool(name: string, a: Record<string, unknown>): Promise<string> {
  if (name === "memory_recall") {
    const q = encodeURIComponent(String(a.query ?? ""));
    const ns = a.namespace ? `&namespace=${encodeURIComponent(String(a.namespace))}` : "";
    const r = await api(`/memory/recall?q=${q}${ns}`) as { hits?: unknown[] };
    return JSON.stringify(r.hits ?? [], null, 1);
  }
  if (name === "memory_propose") {
    if (a.tier !== undefined && a.tier !== "internal" && a.tier !== "confidential") {
      throw new Error(`tier invalid: ${String(a.tier)} (permis: internal | confidential)`);
    }
    const r = await api("/memory/propose", {
      method: "POST",
      body: JSON.stringify({
        text: String(a.text ?? ""), type: a.type ?? "fact",
        tier: a.tier === "confidential" ? "confidential" : "internal",
        source: "pi via MCP",
      }),
    });
    return JSON.stringify(r, null, 1);
  }
  if (name === "memory_manifest") {
    return JSON.stringify(await api("/memory/manifest"), null, 1);
  }
  throw new Error(`tool necunoscut: ${name}`);
}

const send = (msg: unknown) => process.stdout.write(JSON.stringify(msg) + "\n");

type Id = number | string | null;
type Cerere = { id?: Id; method?: string; params?: Record<string, unknown> };

/** JSON-RPC 2.0: eroare cu id-ul cererii (sau null când nu există). */
const eroare = (id: Id, code: number, message: string) =>
  ({ jsonrpc: "2.0", id, error: { code, message } });

/** Un mesaj e obiect JSON-RPC plauzibil? (obiect, nu array/null) */
const eCerere = (x: unknown): x is Cerere =>
  typeof x === "object" && x !== null && !Array.isArray(x);

/**
 * Procesează o cerere. Întoarce răspunsul (sau null dacă e notificare).
 * Orice cerere cu `id` (chiar null) primește răspuns; doar notificările tac.
 */
async function handle(msg: Cerere): Promise<unknown> {
  const { id, method, params } = msg;
  const idRaspuns: Id = id === undefined ? null : id;
  try {
    if (method === "initialize") {
      return { jsonrpc: "2.0", id, result: {
        protocolVersion: (params?.protocolVersion as string) ?? "2024-11-05",
        capabilities: { tools: {} },
        serverInfo: { name: "hades-memoryhub", version: "1.0.0" },
      } };
    }
    if (method === "notifications/initialized" || (typeof method === "string" && method.startsWith("notifications/"))) {
      return null; // notificare: fără răspuns
    }
    if (method === "ping") {
      return { jsonrpc: "2.0", id, result: {} };
    }
    if (method === "tools/list") {
      return { jsonrpc: "2.0", id, result: { tools: TOOLS } };
    }
    if (method === "tools/call") {
      const name = String(params?.name ?? "");
      const a = (params?.arguments ?? {}) as Record<string, unknown>;
      try {
        const text = await callTool(name, a);
        return { jsonrpc: "2.0", id, result: { content: [{ type: "text", text }] } };
      } catch (err) {
        return { jsonrpc: "2.0", id, result: {
          content: [{ type: "text", text: `eroare: ${String(err)}` }], isError: true,
        } };
      }
    }
    // metodă necunoscută: răspundem pentru orice id (inclusiv null)
    return eroare(idRaspuns, -32601, `metodă necunoscută: ${method}`);
  } catch (err) {
    return eroare(idRaspuns, -32603, String(err));
  }
}

/** O linie JSON de pe stdin: obiect, batch sau invalid → răspuns(uri) sau null. */
async function proceseaza(valoare: unknown): Promise<unknown> {
  if (Array.isArray(valoare)) {
    if (valoare.length === 0) return eroare(null, -32600, "batch gol interzis de JSON-RPC");
    const raspunsuri: unknown[] = [];
    for (const item of valoare) {
      if (!eCerere(item)) {
        raspunsuri.push(eroare(null, -32600, "cerere invalidă: se aștepta un obiect JSON-RPC"));
        continue;
      }
      const r = await handle(item);
      if (r !== null) raspunsuri.push(r);
    }
    return raspunsuri.length ? raspunsuri : null;
  }
  if (!eCerere(valoare)) {
    return eroare(null, -32600, "cerere invalidă: se aștepta un obiect JSON-RPC");
  }
  return handle(valoare);
}

/** Scris serializat (o linie = un răspuns), ca batch-urile să nu se întreplece. */
let coada: Promise<void> = Promise.resolve();
const trimite = (răspuns: unknown) => {
  if (răspuns === null) return Promise.resolve();
  send(răspuns);
  return Promise.resolve();
};

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  let nl: number;
  while ((nl = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, nl).trim();
    buffer = buffer.slice(nl + 1);
    if (!line) continue;
    let valoare: unknown;
    try { valoare = JSON.parse(line); }
    catch {
      coada = coada.then(() => { send(eroare(null, -32700, "JSON neparsabil")); });
      continue;
    }
    coada = coada.then(async () => { await trimite(await proceseaza(valoare)); });
  }
});
process.stdin.on("end", () => {
  const line = buffer.trim();
  buffer = "";
  if (!line) return;
  let valoare: unknown;
  try { valoare = JSON.parse(line); }
  catch {
    coada = coada.then(() => { send(eroare(null, -32700, "JSON neparsabil")); });
    return;
  }
  coada = coada.then(async () => { await trimite(await proceseaza(valoare)); });
});
