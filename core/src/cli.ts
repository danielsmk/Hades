/**
 * hades-mem — CLI mic pentru memoria comună (dovada că desktop-ul viitor
 * are deja ușa). Comenzi: manifest | recall <întrebare> | propose <fapt> |
 * proposals. Config: HADES_CORE_URL + HADES_TOKEN_FILE (0600) sau
 * --url/--token-file. Token propriu, revocabil din core.
 */
import { readFileSync } from "node:fs";

export type ParseArgsRezultat = {
  cmd?: string;
  rest: string[];
  opts: Record<string, string>;
  eroare?: string;
};

/** Flagurile cunoscute: toate cer o valoare. */
const FLAGURI = ["--url", "--token-file", "--type", "--tier"] as const;
/** Comenzile cunoscute: nu pot fi consumate ca valoare înainte de cmd. */
const COMENZI = ["manifest", "recall", "propose", "proposals"] as const;

/**
 * Parser pur de argumente (fără efecte laterale, testabil direct).
 * - `--flag valoare` și `--flag=valoare` acceptate; valoarea obligatorie.
 * - valoare lipsă / următorul token începe cu `--` / valoare goală => eroare cu numele flagului.
 * - flag necunoscut => eroare numită.
 * - `--` oprește parsarea de flaguri: restul devine pozițional.
 * - primul token pozițional = cmd, restul = rest.
 */
export function parseArgs(argv: string[]): ParseArgsRezultat {
  const opts: Record<string, string> = {};
  const positional: string[] = [];
  let eroare: string | undefined;
  const seteazaEroare = (msg: string) => { if (!eroare) eroare = msg; };

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (!a.startsWith("--")) {
      positional.push(a);
      continue;
    }
    const eq = a.indexOf("=");
    const nume = eq >= 0 ? a.slice(0, eq) : a;
    if (!(FLAGURI as readonly string[]).includes(nume)) {
      seteazaEroare(`flag necunoscut: ${nume}`);
      continue;
    }
    if (eq >= 0) {
      const valoare = a.slice(eq + 1);
      if (!valoare) seteazaEroare(`flagul ${nume} cere o valoare`);
      else opts[nume.slice(2)] = valoare;
      continue;
    }
    const urmator = argv[i + 1];
    // înainte de cmd, o comandă cunoscută nu e valoare: rămâne pozițional
    const eComanda = positional.length === 0 && urmator !== undefined
      && (COMENZI as readonly string[]).includes(urmator);
    if (urmator === undefined || urmator.startsWith("--") || !urmator || eComanda) {
      // textul pozițional nu e consumat: doar semnalăm eroarea
      seteazaEroare(`flagul ${nume} cere o valoare`);
      continue;
    }
    opts[nume.slice(2)] = urmator;
    i++;
  }

  const [cmd, ...rest] = positional;
  return eroare ? { cmd, rest, opts, eroare } : { cmd, rest, opts };
}

async function main(): Promise<void> {
  const analiza = parseArgs(process.argv.slice(2));
  if (analiza.eroare) {
    console.error(`hades-mem: ${analiza.eroare}`);
    process.exit(2);
  }
  const { cmd, rest, opts } = analiza;

  const BASE = (opts.url ?? process.env.HADES_CORE_URL ?? "http://127.0.0.1:8890").replace(/\/$/, "");
  const tokenFile = opts["token-file"] ?? process.env.HADES_TOKEN_FILE ?? "";
  const token = process.env.HADES_TOKEN
    ?? (tokenFile ? readFileSync(tokenFile.replace(/^~/, process.env.HOME ?? ""), "utf8").trim() : "");

  async function api(path: string, init: RequestInit = {}): Promise<unknown> {
    const r = await fetch(BASE + path, {
      ...init,
      headers: { "content-type": "application/json", "X-Hades-Token": token },
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) {
      console.error(`eroare ${r.status}: ${JSON.stringify(body)}`);
      process.exit(1);
    }
    return body;
  }

  if (cmd === "manifest") {
    console.log(JSON.stringify(await api("/memory/manifest"), null, 1));
  } else if (cmd === "recall") {
    const q = rest.join(" ");
    if (!q) { console.error("folosire: hades-mem recall <întrebare>"); process.exit(2); }
    const r = await api(`/memory/recall?q=${encodeURIComponent(q)}`) as
      { hits: Array<{ text: string; source: string; score: number; tier: string }> };
    if (!r.hits.length) console.log("(nimic găsit)");
    for (const h of r.hits) console.log(`[${h.score}] ${h.text}\n  sursă: ${h.source} · tier: ${h.tier}`);
  } else if (cmd === "propose") {
    const text = rest.join(" ");
    if (!text) { console.error("folosire: hades-mem propose <fapt>"); process.exit(2); }
    const r = await api("/memory/propose", {
      method: "POST",
      body: JSON.stringify({ text, type: opts.type ?? "fact",
        tier: opts.tier ?? "internal", source: "hades-mem CLI" }),
    }) as { proposal: { id: string; kind: string } };
    console.log(`propunere ${r.proposal.id} (${r.proposal.kind}) — pending, așteaptă aprobarea lui Lord`);
  } else if (cmd === "proposals") {
    const r = await api("/memory/proposals") as
      { proposals: Array<{ id: string; kind: string; text: string; reason: string }> };
    if (!r.proposals.length) console.log("(nicio propunere pending)");
    for (const p of r.proposals) console.log(`[${p.kind}] ${p.text}\n  motiv: ${p.reason}`);
  } else {
    console.log("hades-mem manifest | recall <întrebare> | propose <fapt> | proposals");
    process.exit(cmd ? 2 : 0);
  }
}

if ((import.meta as ImportMeta & { main?: boolean }).main) {
  await main();
}
