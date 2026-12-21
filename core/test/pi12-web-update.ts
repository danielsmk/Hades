import { verifica, egal, raport } from "./harness.ts";
import { webFetch } from "../src/web.ts";
import { UpdateStore } from "../src/update.ts";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
// 7 body cancelat pe redirect si pe non-2xx
function raspuns(status: number, headers: Record<string, string>, onCancel: () => void) {
  const body = new ReadableStream<Uint8Array>({ cancel() { onCancel(); } });
  return { status, headers: { get: (n: string) => headers[n.toLowerCase()] ?? null },
    body, text: async () => "" };
}
let anulatRedirect = 0, anulatEroare = 0, hop = 0;
const transportFn = async (req: any) => {
  hop++;
  if (req.url.hostname === "example.com")
    return raspuns(302, { location: "https://cdn.example.net/p" }, () => anulatRedirect++);
  return raspuns(200, { "content-type": "text/html" }, () => {});
};
// 200 fara body citibil complet ar bloca; folosim text html prin body inchis separat mai jos
const dns = async (h: string) => h === "example.com" ? ["93.184.216.34"] : ["151.101.1.69"];
try { await webFetch("https://example.com/", { resolveDns: dns, transportFn: async (req: any) =>
  req.url.hostname === "example.com"
    ? raspuns(302, { location: "https://cdn.example.net/p" }, () => anulatRedirect++)
    : raspuns(500, {}, () => anulatEroare++) }); } catch { /* 500 asteptat */ }
egal(anulatRedirect, 1, "7 body redirect cancelat");
egal(anulatEroare, 1, "7 body non-2xx cancelat");
// 9 writeManifest downgrade / egal-diferit respins, identic ok, mai nou ok
const dir = mkdtempSync(join(tmpdir(), "pi12-update-"));
const store = new UpdateStore(dir);
const m = (version: string, versionCode: number, sha: string) => ({
  version, versionCode, file: "hades.apk", sha256: sha, size: 10,
  changelog: "x", published_at: "2026-12-21T00:00:00Z" });
store.writeManifest(m("0.20.0", 20, "a".repeat(64)));
let cod = "";
try { store.writeManifest(m("0.19.0", 19, "b".repeat(64))); } catch (e: any) { cod = e.code; }
egal(cod, "DOWNGRADE", "9 downgrade respins");
cod = "";
try { store.writeManifest(m("0.20.1", 20, "b".repeat(64))); } catch (e: any) { cod = e.code; }
egal(cod, "DOWNGRADE", "9 egal dar diferit respins");
store.writeManifest(m("0.20.0", 20, "a".repeat(64))); // identic semantic: ok
verifica(true, "9 identic ok");
store.writeManifest(m("0.21.0", 21, "c".repeat(64)));
egal(store.published()?.versionCode, 21, "9 mai nou ok");
raport("pi12-web-update");
