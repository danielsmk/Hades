/**
 * Creează un device MemoryHub direct pe PC (autoritate = filesystem local).
 * Tokenul brut merge DOAR în fișierul --token-out (0600), niciodată stdout.
 * Folosire: bun run src/admin-device.ts --data ~/meow-core/data --name pi \
 *   --scope cloud --perms read,propose --token-out ~/.config/hades/pi-token
 * Permisiuni: read,propose,approve,mission,admin,hands.read,hands.propose,
 * hands.execute (hands.* doar pentru scope local; la cloud sunt tăiate).
 */
import { chmodSync, existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { DeviceStore, type DeviceScope } from "./auth.ts";

export interface AdminArgs {
  dataDir: string;
  name: string;
  scope: DeviceScope;
  perms: string[];
  tokenOut: string;
  eroare?: string;
}

const expand = (p: string) => p.replace(/^~/, process.env.HOME ?? "");

/**
 * Parser pur, fail-closed pentru flagurile admin-device.
 * Flagurile cunoscute cer toate valoare; lipsa valorii (sau următorul token
 * care începe cu `--`) și flagurile necunoscute produc eroare numită.
 */
export function parseAdminArgs(argv: string[]): AdminArgs {
  const rezultat: AdminArgs = {
    dataDir: "data",
    name: "device",
    scope: "cloud",
    perms: [],
    tokenOut: "",
  };
  const cunoscute = new Set(["--data", "--name", "--scope", "--perms", "--token-out"]);
  let tokenOutBrut = "";

  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i]!;
    if (!cunoscute.has(flag)) {
      return { ...rezultat, eroare: `flag necunoscut: ${flag}` };
    }
    const valoare = argv[i + 1];
    if (valoare === undefined || valoare.startsWith("--")) {
      return { ...rezultat, eroare: `lipsește valoarea pentru ${flag}` };
    }
    i++;
    switch (flag) {
      case "--data": rezultat.dataDir = valoare; break;
      case "--name": rezultat.name = valoare; break;
      case "--scope":
        if (valoare !== "local" && valoare !== "cloud") {
          return { ...rezultat, eroare: `valoare invalidă pentru --scope: ${valoare} (doar local|cloud)` };
        }
        rezultat.scope = valoare;
        break;
      case "--perms": {
        // --perms prezent dar gol = eroare; lipsa flagului rămâne perms [] (default la creare).
        const permisiuni = valoare.split(",").map((s) => s.trim()).filter(Boolean);
        if (permisiuni.length === 0) {
          return { ...rezultat, eroare: `valoare goală pentru --perms: ${JSON.stringify(valoare)}` };
        }
        rezultat.perms = permisiuni;
        break;
      }
      case "--token-out": tokenOutBrut = valoare; break;
    }
  }

  if (!tokenOutBrut) {
    return { ...rezultat, eroare: "lipsește --token-out" };
  }
  rezultat.dataDir = expand(rezultat.dataDir);
  rezultat.tokenOut = expand(tokenOutBrut);
  return rezultat;
}

// `import.meta.main` există în Bun, dar nu și în tipurile Node: citim defensiv.
const ruleazăDirect = Boolean((import.meta as ImportMeta & { main?: boolean }).main);

if (ruleazăDirect) {
  const args = parseAdminArgs(process.argv.slice(2));
  if (args.eroare) { console.error(args.eroare); process.exit(2); }
  const { dataDir, name, scope, perms, tokenOut } = args;

  if (existsSync(tokenOut)) {
    console.error(`--token-out există deja, refuz suprascrierea: ${tokenOut}`);
    process.exit(2);
  }

  const store = new DeviceStore(dataDir);
  const { device_id, token } = store.createDevice(name, scope, perms.length ? perms : undefined);
  mkdirSync(dirname(tokenOut), { recursive: true });
  writeFileSync(tokenOut, token + "\n", { mode: 0o600 });
  chmodSync(tokenOut, 0o600);
  console.log(`device ${name} (${device_id}, scope ${scope}) creat; token în ${tokenOut} (0600)`);
}
