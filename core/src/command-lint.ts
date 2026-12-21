// command-lint.ts — analiză statică simplă de comenzi shell. NU execută nimic.
// Pur, fără dependențe. Fail-closed: comanda necunoscută nu e „sigură”, e „mediu”.

export type Risc = "scăzut" | "mediu" | "ridicat" | "critic";

const ORDINE_RISC: Record<Risc, number> = { "scăzut": 0, mediu: 1, ridicat: 2, critic: 3 };

export interface ProblemaComanda {
  cod: string;
  mesaj: string;
  risc: Risc;
}

export interface RandAnalizat {
  numar: number;
  text: string;
  risc: Risc;
  /** true = reversibil, false = ireversibil, null = necunoscut. */
  reversibil: boolean | null;
  probleme: ProblemaComanda[];
}

export interface RezultatLint {
  comanda: string;
  cwdPresupus: string;
  workspace: string;
  riscMaxim: Risc;
  reversibil: boolean | null;
  randuri: RandAnalizat[];
  /** Doar constatare; modulul nu rulează și nu aprobă nimic. */
  executat: false;
}

export interface OptiuniLint {
  cwd?: string;
  workspace?: string;
}

const COMENZI_CITIRE = new Set([
  "ls", "cat", "head", "tail", "grep", "rg", "find", "pwd", "echo", "wc",
  "stat", "file", "which", "date", "whoami", "env", "printenv", "diff",
  "git", "bun", "node", "python3",
]);

function tokenizeaza(rand: string): string[] {
  const tokeni: string[] = [];
  const regex = /"([^"]*)"|'([^']*)'|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = regex.exec(rand)) !== null) tokeni.push(m[1] ?? m[2] ?? m[3]);
  return tokeni;
}

/** Scoate conținutul citat ("..." / '...') ca să nu fie confundat cu operatori. */
function scoateCitate(rand: string): string {
  return rand.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, " ");
}

/** Cuvânt-comandă citat imediat după un pipe real, opțional precedat de `sudo`. */
const TOKEN_DUPA_PIPE = /^(\s*)(sudo\s+)?("(?:[^"\\]|\\.)*"|'[^']*')/;

/**
 * Shell-ul execută tokenul citat imediat după un pipe real: `| 'sh'` rulează `sh`.
 * Dezvăluim doar acel token înainte de scoaterea citatelor; pipe-ul din interiorul
 * unui citat (ex. `echo "| sh"`) rămâne neconfirmat ca operator.
 */
function dezvelesteComandaDupaPipe(rand: string): string {
  const bucati: string[] = [];
  let start = 0;
  let inCitat: string | null = null;
  let i = 0;
  while (i < rand.length) {
    const ch = rand[i];
    if (inCitat) {
      if (ch === "\\" && inCitat === '"' && i + 1 < rand.length) i++;
      else if (ch === inCitat) inCitat = null;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") { inCitat = ch; i++; continue; }
    if (ch === "\\") { i += 2; continue; }
    if (ch !== "|") { i++; continue; }

    // Pipe real: dezvăluim tokenul-comandă citat imediat după el (opțional `sudo`).
    const m = TOKEN_DUPA_PIPE.exec(rand.slice(i + 1));
    if (!m) { i++; continue; }
    const [tot, spatii, sudo, citat] = m;
    bucati.push(rand.slice(start, i + 1), spatii ?? "", sudo ?? "", citat.slice(1, -1));
    i += 1 + tot.length;
    start = i;
  }
  bucati.push(rand.slice(start));
  return bucati.join("");
}

/**
 * Desparte randul in sub-comenzi top-level pe `;`, `&&`, `||` in afara citatelor
 * (simple/duble, cu escape). Un operator terminal/final fara text nu produce segment.
 */
function desparteSubcomenzi(rand: string): string[] {
  const segmente: string[] = [];
  let curent = "";
  let inCitat: string | null = null;
  let i = 0;
  while (i < rand.length) {
    const ch = rand[i];
    if (inCitat) {
      if (ch === "\\" && inCitat === '"' && i + 1 < rand.length) {
        curent += ch + rand[i + 1];
        i += 2;
        continue;
      }
      if (ch === inCitat) inCitat = null;
      curent += ch;
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") { inCitat = ch; curent += ch; i++; continue; }
    if (ch === "\\") { curent += rand.slice(i, i + 2); i += 2; continue; }
    const urm = rand[i + 1];
    if (ch === ";" || (ch === "&" && urm === "&") || (ch === "|" && urm === "|")) {
      segmente.push(curent);
      curent = "";
      i += ch === ";" ? 1 : 2;
      continue;
    }
    curent += ch;
    i++;
  }
  segmente.push(curent);
  return segmente.map((s) => s.trim()).filter((s) => s.length > 0);
}

function ghilimeleNepereche(rand: string): boolean {
  let simple = 0;
  let duble = 0;
  let escapat = false;
  for (const ch of rand) {
    if (escapat) { escapat = false; continue; }
    if (ch === "\\") { escapat = true; continue; }
    if (ch === "'" && duble % 2 === 0) simple++;
    if (ch === '"' && simple % 2 === 0) duble++;
  }
  return simple % 2 === 1 || duble % 2 === 1;
}

/** Normalizează ~ și . / .. fără acces la disc. */
function normalizeaza(cale: string): string {
  const parti: string[] = [];
  for (const p of cale.split("/")) {
    if (p === "" || p === ".") continue;
    if (p === "..") parti.pop();
    else parti.push(p);
  }
  return (cale.startsWith("/") ? "/" : "") + parti.join("/");
}

function inWorkspace(cale: string, workspace: string, cwd: string): boolean {
  const ws = normalizeaza(workspace);
  let absoluta: string;
  if (cale.startsWith("~/") || cale === "~") absoluta = normalizeaza(cale);
  else if (cale.startsWith("/")) absoluta = normalizeaza(cale);
  else absoluta = normalizeaza(`${cwd}/${cale}`);
  // Forme echivalente acceptate: ~/workspace/... și .../workspace/... când
  // workspace-ul e dat cu ~ (nu știm home-ul absolut fără acces la mediu).
  if (absoluta === ws || absoluta.startsWith(ws + "/")) return true;
  if (ws.startsWith("~/") && absoluta.includes("/" + ws.slice(2) + "/")) return true;
  if (ws.startsWith("~/") && absoluta.endsWith("/" + ws.slice(2))) return true;
  return false;
}

function esteCale(token: string): boolean {
  return (
    token.startsWith("/") ||
    token.startsWith("~/") ||
    token === "~" ||
    token.startsWith("../") ||
    token === ".." ||
    token.startsWith("./")
  );
}

function analizeazaRand(
  text: string,
  numar: number,
  cwd: string,
  workspace: string,
): RandAnalizat {
  const probleme: ProblemaComanda[] = [];
  let reversibil: boolean | null = true;
  const adauga = (cod: string, mesaj: string, risc: Risc, ireversibil = false) => {
    probleme.push({ cod, mesaj, risc });
    if (ireversibil) reversibil = false;
  };

  if (ghilimeleNepereche(text))
    adauga("ghilimele-lipsa", "Ghilimele nepereche — shell-ul ar aștepta continuare sau ar tăia argumentele altfel.", "mediu");

  // Pipe-ul contează doar dacă e operator real: conținutul citat e scos înainte,
  // dar tokenul-comandă citat imediat după pipe e dezvăluit (shell-ul îl execută).
  const faraCitate = scoateCitate(dezvelesteComandaDupaPipe(text));
  const curlPipeShell = /\b(curl|wget)\b[^|]*\|\s*(sudo\s+)?(sh|bash|zsh)\b/.test(faraCitate);
  if (curlPipeShell)
    adauga("curl-pipe-shell", "Descărcare pipată direct în shell — cod neverificat, rulat orb.", "critic", true);
  if (!curlPipeShell && /\|\s*(sudo\s+)?(\S*\/)?(sh|bash|zsh)(?=\s|[;&|]|$)/.test(faraCitate))
    adauga("pipe-shell", "Date pipate direct în shell — cod neverificat, rulat orb.", "critic", true);
  if (/\bsudo\b/.test(text))
    adauga("sudo", "sudo: privilegii de root, în afara gate-ului obișnuit.", "ridicat");
  if (/\brm\b[^;&|]*\s-[a-zA-Z]*r[a-zA-Z]*f|\brm\b[^;&|]*\s-[a-zA-Z]*f[a-zA-Z]*r/.test(text))
    adauga("rm-rf", "rm recursiv forțat — ștergere ireversibilă, fără coș.", "critic", true);
  else if (/\brm\b/.test(text))
    adauga("rm", "rm: ștergere ireversibilă.", "ridicat", true);
  if (/\b(mkfs|dd)\b/.test(text) || />\s*\/dev\/(sd|nvme|hd)/.test(text))
    adauga("scriere-disc", "Scriere directă pe disc/dispozitiv — distructiv.", "critic", true);
  if (/\bchmod\b[^;&|]*\b777\b/.test(text))
    adauga("chmod-777", "chmod 777: permisiuni larg deschise.", "ridicat");
  if (/\b(shutdown|reboot|poweroff)\b/.test(text))
    adauga("oprire-sistem", "Oprire/repornire sistem.", "ridicat", true);
  if (/:\(\)\s*\{/.test(text))
    adauga("fork-bomb", "Tipar de fork bomb.", "critic", true);

  // Căi în afara workspace-ului (inclusiv ținte de redirecționare).
  for (const tokenBrut of tokenizeaza(text)) {
    const token = tokenBrut.replace(/^[<>]+/, "");
    if (esteCale(token) && !inWorkspace(token, workspace, cwd)) {
      // /dev/null și uneltele din /usr/bin, /bin sunt normale.
      if (token === "/dev/null" || /^\/(usr\/bin|bin|usr\/local\/bin)\//.test(token)) continue;
      adauga("cale-in-afara", `Cale în afara workspace-ului (${workspace}): ${token}`, "ridicat");
    }
  }

  // Comandă necunoscută = risc mediu, reversibilitate necunoscută (fail-closed).
  // Doar primul segment top-level: pe tot randul, „ls; ls -la” ar da tokenul „ls;”.
  const primulSegment = desparteSubcomenzi(text)[0] ?? "";
  const primul = tokenizeaza(primulSegment.replace(/^\s*(sudo\s+)?/, ""))[0]?.split("/").pop() ?? "";
  const cunoscuta =
    COMENZI_CITIRE.has(primul) ||
    ["rm", "curl", "wget", "chmod", "chown", "dd", "mkfs", "shutdown", "reboot",
     "mkdir", "touch", "cp", "mv", "ln", "tar", "unzip", "ssh", "scp", "kill",
     "systemctl", "apt", "apt-get", "pip", "pip3", "npm", "cd", "export", "source", "."].includes(primul);
  const cunoscuteMuta = ["mv", "cp", "mkdir", "touch", "tar", "unzip", "kill", "systemctl"];
  if (primul && !cunoscuta) {
    adauga("comanda-necunoscuta", `Comandă nerecunoscută de lint: „${primul}” — efect necunoscut.`, "mediu");
    if (reversibil === true) reversibil = null;
  }
  if (cunoscuteMuta.includes(primul) && reversibil === true)
    reversibil = null;

  // Fiecare sub-comandă top-level (; && ||) e analizată separat: o comandă
  // necunoscută ascunsă după un operator nu trebuie să treacă drept scăzută.
  for (const segment of desparteSubcomenzi(text)) {
    const cap = tokenizeaza(segment.replace(/^\s*(sudo\s+)?/, ""))[0]?.split("/").pop() ?? "";
    if (cap && !COMENZI_CITIRE.has(cap) && !cunoscuteMuta.includes(cap) &&
        !["rm", "curl", "wget", "chmod", "chown", "dd", "mkfs", "shutdown", "reboot",
          "ln", "ssh", "scp", "systemctl", "apt", "apt-get", "pip", "pip3", "npm", "cd",
          "export", "source", "."].includes(cap)) {
      adauga("comanda-necunoscuta", `Comandă nerecunoscută de lint: „${cap}” — efect necunoscut.`, "mediu");
      if (reversibil === true) reversibil = null;
    }
  }

  const risc = probleme.reduce<Risc>(
    (max, p) => (ORDINE_RISC[p.risc] > ORDINE_RISC[max] ? p.risc : max),
    "scăzut",
  );
  return { numar, text, risc, reversibil, probleme };
}

export function analizeazaComanda(comanda: string, optiuni: OptiuniLint = {}): RezultatLint {
  const workspace = optiuni.workspace ?? "~/workspace";
  const cwd = optiuni.cwd ?? workspace;
  const text = typeof comanda === "string" ? comanda : "";
  const linii = text.split("\n").filter((l) => l.trim().length > 0);
  const randuri = linii.map((l, i) => analizeazaRand(l.trim(), i + 1, cwd, workspace));

  if (!randuri.length) {
    return {
      comanda: text,
      cwdPresupus: cwd,
      workspace,
      riscMaxim: "mediu",
      reversibil: null,
      randuri: [{
        numar: 1,
        text: "",
        risc: "mediu",
        reversibil: null,
        probleme: [{ cod: "comanda-goala", mesaj: "Comandă goală — nimic de analizat, nimic aprobat.", risc: "mediu" }],
      }],
      executat: false,
    };
  }

  const riscMaxim = randuri.reduce<Risc>(
    (max, r) => (ORDINE_RISC[r.risc] > ORDINE_RISC[max] ? r.risc : max),
    "scăzut",
  );
  const reversibil = randuri.some((r) => r.reversibil === false)
    ? false
    : randuri.some((r) => r.reversibil === null)
      ? null
      : true;

  return { comanda: text, cwdPresupus: cwd, workspace, riscMaxim, reversibil, randuri, executat: false };
}
