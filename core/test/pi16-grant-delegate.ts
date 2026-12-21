import assert from "./assert-shim.ts";
import { emiteGrantAgentipedia, autorizeazaAcces } from "../src/agentipedia-grant.ts";
import { runConfinedPi } from "../src/delegate-sandbox.ts";
import { mkdtempSync, writeFileSync, symlinkSync, chmodSync, openSync, closeSync, constants as fsC } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
let n = 0; const check = (name: string, cond: boolean, extra = "") => { n++; assert.ok(cond, `${name} ${extra}`); console.log(`ok ${n} - ${name}`); };

// 3 grant malformat
const e: any = emiteGrantAgentipedia({ principal: "pi", scope: ["agentipedia:read-only"], ttlMs: 60000, maxFolosiri: 5, acumMs: 1000, csrfToken: "x", csrfAsteptat: "x" });
check("grant emis", e.emis === true, JSON.stringify(e));
for (const [nume, scope] of [["undefined", undefined], ["non-array", "agentipedia:read-only"], ["gol", []], ["element non-string", [42]]] as any[]) {
  let rez: any = null, aruncat = "";
  try { rez = autorizeazaAcces({ ...e.grant, scope }, "agentipedia:read-only", 2000); } catch (err) { aruncat = String(err); }
  check(`scope ${nume}: refuz grant-malformat fara throw/consum`, !aruncat && rez?.permis === false && rez?.cod === "grant-malformat" && rez?.folosiriRamase === e.grant.folosiriRamase, aruncat || JSON.stringify(rez));
}
check("grant valid inca permis", autorizeazaAcces(e.grant, "agentipedia:read-only", 2000).permis === true);

// 4 delegate symlink fail-closed
const dir = mkdtempSync(join(tmpdir(), "pi16-delegate-"));
const piBin = join(dir, "pi-fals.sh");
writeFileSync(piBin, "#!/bin/sh\necho RULAT\n"); chmodSync(piBin, 0o755);
async function incearca(nume: string, pregateste: (work: string) => void) {
  const work = mkdtempSync(join(tmpdir(), "pi16-work-"));
  writeFileSync(join(work, "fisier.txt"), "ok");
  pregateste(work);
  const fd = openSync(work, fsC.O_RDONLY | fsC.O_DIRECTORY!);
  let eroare = "", out = "";
  try { const r = await runConfinedPi({ sandboxDirFd: fd, piBin, piArgs: [], timeoutMs: 10000 }); out = r.stdout; }
  catch (err) { eroare = err instanceof Error ? err.message : String(err); }
  finally { closeSync(fd); }
  check(nume, /symlink/i.test(eroare) && !out.includes("RULAT"), eroare || out);
}
await incearca("symlink extern refuzat, pi nu ruleaza", (w) => symlinkSync("/etc/hosts", join(w, "link.txt")));
await incearca("symlink intern refuzat, pi nu ruleaza", (w) => symlinkSync("fisier.txt", join(w, "link.txt")));
console.log(`pi16-grant-delegate: ${n}/${n}`);
