import assert from "./assert-shim.ts";
import { umanizeazăEroare } from "../src/error-humanizer.ts";
import { curataUrl } from "../src/share-intake.ts";
let n = 0; const check = (name: string, cond: boolean, extra = "") => { n++; assert.ok(cond, `${name} ${extra}`); console.log(`ok ${n} - ${name}`); };

// 11 error fisier-lipsa
check("ENOENT => fisier-lipsa cunoscut", (umanizeazăEroare("ENOENT: no such file or directory, open '/x'") as any).fel === "fisier-lipsa" && umanizeazăEroare("ENOENT").cunoscută === true);
check("no such file => fisier-lipsa", (umanizeazăEroare("open failed: No such file") as any).fel === "fisier-lipsa");
check("ENOSPC ramane necunoscuta (felie separata)", umanizeazăEroare("ENOSPC: no space left on device").fel === "necunoscută");
check("EACCES ramane permisiune", umanizeazăEroare("EACCES: permission denied").fel === "permisiune");
check("fetch failed ramane relay-jos", umanizeazăEroare("fetch failed").fel === "relay-jos");

// 12 share userinfo
check("url cu user:parola => null", curataUrl("https://user:parola@exemplu.ro/pagina") === null);
check("url doar username => null", curataUrl("https://user@exemplu.ro/pagina") === null);
check("url normal pastrat, tracking scos", curataUrl("https://exemplu.ro/pagina?utm_source=x&a=1") === "https://exemplu.ro/pagina?a=1");
check("url invalid => null", curataUrl("nu e url") === null);
console.log(`pi16-error-share: ${n}/${n}`);
