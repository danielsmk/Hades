import { parseArgs } from "../src/cli.ts";
import { verifica, egal, raport } from "./harness.ts";

// 1. mcp-memory: input invalid/batch/id-null primesc raspuns JSON-RPC, notificarile nu
const input = [
  "null", "5", "[]",
  JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "ping" },
    { jsonrpc: "2.0", method: "notifications/initialized" }, 7]),
  JSON.stringify({ jsonrpc: "2.0", id: null, method: "metoda-necunoscuta" }),
  JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
].join("\n") + "\n";
const BunAny = (globalThis as unknown as { Bun: { spawnSync: (cmd: string[], opt: unknown) => { stdout: Uint8Array } } }).Bun;
const r = BunAny.spawnSync([process.argv[0] ?? "bun", "run", "src/mcp-memory.ts"], {
  stdin: new TextEncoder().encode(input),
  env: { ...process.env, HADES_TOKEN: "", HADES_TOKEN_FILE: "" },
});
const linii = new TextDecoder().decode(r.stdout).split("\n")
  .filter((l: string) => l.trim().startsWith("{") || l.trim().startsWith("["));
egal(linii.length, 5, "5 raspunsuri (notificarea singura fara raspuns)");
const p = linii.map((l: string) => JSON.parse(l));
verifica(p[0]?.error?.code === -32600 && p[0]?.id === null, "null -> -32600 id null");
verifica(p[1]?.error?.code === -32600 && p[1]?.id === null, "5 -> -32600 id null");
verifica(p[2]?.error?.code === -32600 && p[2]?.id === null, "batch gol -> -32600 id null");
verifica(Array.isArray(p[3]) && p[3].length === 2, "batch amestecat -> array cu 2 (notificarea exclusa)");
verifica(p[3]?.[0]?.id === 1 && p[3]?.[0]?.result !== undefined, "batch ping result");
verifica(p[3]?.[1]?.error?.code === -32600 && p[3]?.[1]?.id === null, "batch element invalid -> -32600");
verifica(p[4]?.error?.code === -32601 && p[4]?.id === null, "id null metoda necunoscuta -> -32601 id null, nu tacut");

// 2. cli parseArgs pur
let a = parseArgs(["recall", "ce", "stii", "--url", "http://x:9"]);
egal(a.cmd, "recall", "cmd"); egal(a.rest.join(" "), "ce stii", "rest"); egal(a.opts.url, "http://x:9", "opts.url");
verifica(!a.eroare, "fara eroare la flag valid");
a = parseArgs(["recall", "text", "--url"]);
verifica(!!a.eroare && a.eroare.includes("--url"), "flag fara valoare = eroare numita");
egal(a.rest.join(" "), "text", "textul nu e mancat de flag");
a = parseArgs(["propose", "fapt", "--type"]);
verifica(!!a.eroare && a.eroare.includes("--type"), "--type fara valoare = eroare");
a = parseArgs(["propose", "--type=fact", "--tier=internal", "un", "fapt"]);
verifica(!a.eroare && a.opts.type === "fact" && a.opts.tier === "internal", "--x=v acceptat");
egal(a.rest.join(" "), "un fapt", "rest dupa --x=v");
a = parseArgs(["recall", "--", "--url", "nu-e-flag"]);
verifica(!a.eroare && a.rest.join(" ") === "--url nu-e-flag", "-- termina flagurile");
a = parseArgs(["recall", "--necunoscut", "x"]);
verifica(!!a.eroare && a.eroare.includes("--necunoscut"), "flag necunoscut = eroare");
a = parseArgs(["recall", "--url="]);
verifica(!!a.eroare, "valoare goala --url= = eroare");
raport("pi14-mcp-cli");
