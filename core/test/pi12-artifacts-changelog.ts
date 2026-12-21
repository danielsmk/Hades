import { verifica, egal, raport } from "./harness.ts";
import { ArtifactsStore } from "../src/artifacts.ts";
import { genereazaChangelog } from "../src/changelog.ts";
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// 10 id determinist: acelasi continut ok, alt continut conflict, legacy fara hash read-only la create
const dir = mkdtempSync(join(tmpdir(), "pi12-art-"));
const store = new ArtifactsStore(dir);
const id = "abcdef123456";
const a1 = store.create({ id, title: "T", text: "continut A" });
const a2 = store.create({ id, title: "T", text: "continut A" });
egal(a2.id, a1.id, "10 reluare identica ok");
let mesaj = "";
try { store.create({ id, title: "T", text: "continut B" }); } catch (e: any) { mesaj = e.message; }
verifica(mesaj.includes("artefact-id-conflict"), "10 continut diferit conflict: " + mesaj);
// legacy: meta fara inputHash scris manual
const dir2 = mkdtempSync(join(tmpdir(), "pi12-art2-"));
const store2 = new ArtifactsStore(dir2);
mkdirSync(store2.dir, { recursive: true });
writeFileSync(join(store2.dir, "123456abcdef.html"), "<html>vechi</html>");
writeFileSync(join(store2.dir, "123456abcdef.json"), JSON.stringify(
  { id: "123456abcdef", title: "Vechi", kind: "card", created_at: "2026-01-01T00:00:00Z", size: 18 }));
verifica(store2.get("123456abcdef") !== null, "10 legacy citibil");
mesaj = "";
try { store2.create({ id: "123456abcdef", title: "Vechi", text: "orice" }); }
catch (e: any) { mesaj = e.message; }
verifica(mesaj.includes("artefact-id-conflict"), "10 legacy create respins read-only: " + mesaj);
// 11 changelog acum invalid
const manifest = { titlu: "X", problema: "Y", teste: { trecute: 1, totale: 1 }, hash: "abc" };
const g = genereazaChangelog([manifest], { acum: Number.NaN });
egal(g.generatLa, 0, "11 generatLa 0 la NaN");
egal(g.gataDePublicare, false, "11 nu e gata de publicare cu data invalida");
const g2 = genereazaChangelog([manifest], { acum: 1767225600000 });
egal(g2.generatLa, 1767225600000, "11 data valida pastrata");
egal(g2.gataDePublicare, true, "11 gata cu data valida");
raport("pi12-artifacts-changelog");
