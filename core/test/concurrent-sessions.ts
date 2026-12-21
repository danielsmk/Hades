import { readFileSync } from "node:fs";
import { RegistruSesiuni } from "../src/concurrent-sessions.ts";

let pass = 0, fail = 0;
const check = (nume: string, cond: boolean) => {
  if (cond) { pass++; console.log("✓", nume); }
  else { fail++; console.log("✗", nume); }
};
const eq = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// deschidere + izolare stare între sesiuni
const r = new RegistruSesiuni();
const a = r.deschide("s-a", "owner-a", 1000, 5000);
check("deschide A ok epoch 1 expira absolut", a.ok && a.lease.epoch === 1 && a.lease.expiraLaMs === 6000);
const b = r.deschide("s-b", "owner-b", 1000, 5000);
check("deschide B ok", b.ok && b.lease.epoch === 1);
check("scrie A", r.scrie("s-a", "owner-a", 1, { contor: 1, lista: ["x"] }, 1100).ok);
check("scrie B", r.scrie("s-b", "owner-b", 1, { contor: 99 }, 1100).ok);
check("izolare: A intact", eq((r.citeste("s-a") as any).stare, { contor: 1, lista: ["x"] }));
check("izolare: B intact", eq((r.citeste("s-b") as any).stare, { contor: 99 }));

// izolare ambele direcții (mutare obiect trimis + returnat)
const trimis: any = { adanc: { v: 1 } };
r.scrie("s-a", "owner-a", 1, trimis, 1200);
trimis.adanc.v = 777;
check("mutarea obiectului trimis nu corupe", (r.citeste("s-a") as any).stare?.adanc?.v === 1);
const citit: any = (r.citeste("s-a") as any).stare;
if (citit?.adanc) citit.adanc.v = 888;
check("mutarea obiectului returnat nu corupe", (r.citeste("s-a") as any).stare?.adanc?.v === 1);

// fencing: owner greșit / epoch greșit, stare neschimbată
const f1 = r.scrie("s-a", "owner-b", 1, { contor: -1 }, 1300);
check("scrie owner greșit respins", !f1.ok && f1.cod === "fencing");
const f2 = r.scrie("s-a", "owner-a", 99, { contor: -1 }, 1300);
check("scrie epoch greșit respins", !f2.ok && f2.cod === "fencing");
check("stare neschimbată după fencing", (r.citeste("s-a") as any).stare?.adanc?.v === 1);

// ocupată de alt owner cât lease activ; același owner idempotent
const oc = r.deschide("s-a", "owner-b", 1400, 5000);
check("deschide ocupată respins", !oc.ok && oc.cod === "ocupata");
const idem = r.deschide("s-a", "owner-a", 1400, 5000);
check("același owner idempotent, epoch+expirare neschimbate",
  idem.ok && idem.lease.epoch === 1 && idem.lease.expiraLaMs === 6000);

// validări intrare
check("id gol respins", !r.deschide("", "o", 1500, 1000).ok);
check("owner doar spații respins", !r.deschide("s-x", "   ", 1500, 1000).ok);
check("ttl 0 respins", !r.deschide("s-x", "o", 1500, 0).ok);
check("ttl NaN respins", !r.deschide("s-x", "o", 1500, Number.NaN).ok);
check("ttl peste plafon respins", !r.deschide("s-x", "o", 1500, 86_400_001).ok);
check("stare ne-JSON (funcție) respinsă", !r.scrie("s-a", "owner-a", 1, { f: () => 1 }, 1500).ok);
const ciclu: any = {}; ciclu.eu = ciclu;
check("stare ciclică respinsă fără crash", !r.scrie("s-a", "owner-a", 1, ciclu, 1500).ok);
check("citeste inexistentă", !(r.citeste("nu-exista") as any).ok && (r.citeste("nu-exista") as any).cod === "inexistenta");

// ceas înapoi: refuz fără efect
const inapoi = r.scrie("s-a", "owner-a", 1, { adanc: { v: 2 } }, 900);
check("ceas înapoi respins", !inapoi.ok && inapoi.cod === "ceas-inapoi");
check("ceas înapoi fără efect", (r.citeste("s-a") as any).stare?.adanc?.v === 1);

// expirare + preluare + anti-ABA
const r2 = new RegistruSesiuni();
r2.deschide("s", "owner-a", 0, 1000);
r2.scrie("s", "owner-a", 1, { v: "a" }, 100);
check("la expiraLaMs exact lease-ul e expirat",
  !r2.scrie("s", "owner-a", 1, { v: "tarziu" }, 1000).ok);
const preluat = r2.deschide("s", "owner-b", 1000, 1000);
check("preluare după expirare epoch 2", preluat.ok && preluat.lease.epoch === 2);
check("starea supraviețuiește preluării", eq((r2.citeste("s") as any).stare, { v: "a" }));
r2.scrie("s", "owner-b", 2, { v: "b" }, 1100);
check("vechiul owner nu mai scrie (fencing)", !r2.scrie("s", "owner-a", 1, { v: "a2" }, 1200).ok);
// lease-ul lui B expiră; A revine: epoch trebuie să crească, nu să revină la 1
const revenit = r2.deschide("s", "owner-a", 2000, 1000);
check("anti-ABA: epoch monotonic 3", revenit.ok && revenit.lease.epoch === 3);
check("anti-ABA: epoch 1 rămâne mort", !r2.scrie("s", "owner-a", 1, { v: "zombie" }, 2100).ok);
check("scriere cu epoch curent ok", r2.scrie("s", "owner-a", 3, { v: "a3" }, 2100).ok);

// reînnoire + eliberare
const r3 = new RegistruSesiuni();
r3.deschide("s", "o1", 0, 1000);
const ren = r3.reinnoieste("s", "o1", 1, 500, 1000);
check("reînnoire expira absolut nou", ren.ok && ren.lease.expiraLaMs === 1500);
check("reînnoire owner greșit respinsă", !r3.reinnoieste("s", "o2", 1, 600, 1000).ok);
check("reînnoire după expirare respinsă", !r3.reinnoieste("s", "o1", 1, 1500, 1000).ok);
const r4 = new RegistruSesiuni();
r4.deschide("s", "o1", 0, 5000);
r4.scrie("s", "o1", 1, { v: 1 }, 100);
check("elibereaza ok", r4.elibereaza("s", "o1", 1, 200).ok);
const dupa = r4.deschide("s", "o2", 300, 5000);
check("după eliberare epoch crește", dupa.ok && dupa.lease.epoch === 2);
check("stare păstrată după eliberare+preluare", eq((r4.citeste("s") as any).stare, { v: 1 }));
check("elibereaza cu epoch vechi respinsă", !r4.elibereaza("s", "o1", 1, 400).ok);

// snapshot/restore crash: expirate eliberate, valide intacte, epoch păstrat
const r5 = new RegistruSesiuni();
r5.deschide("vie", "o1", 0, 10_000);
r5.deschide("moarta1", "o2", 0, 1000);
r5.deschide("moarta2", "o3", 0, 500);
r5.scrie("vie", "o1", 1, { v: "vie" }, 100);
r5.scrie("moarta1", "o2", 1, { v: "m1" }, 100);
r5.scrie("moarta2", "o3", 1, { v: "m2" }, 100);
const snap = r5.snapshot(200);
const rest = RegistruSesiuni.restaureaza(snap, 2000);
check("restore ok", rest.ok);
check("restore: expirate raportate", rest.ok && eq([...rest.expirate].sort(), ["moarta1", "moarta2"]));
check("restore: sesiunea vie intactă + poate scrie",
  rest.ok && eq((rest.registru.citeste("vie") as any).stare, { v: "vie" }) &&
  rest.registru.scrie("vie", "o1", 1, { v: "vie2" }, 2100).ok);
check("restore: starea expirată păstrată, lease liber",
  rest.ok && eq((rest.registru.citeste("moarta1") as any).stare, { v: "m1" }) &&
  (rest.registru.citeste("moarta1") as any).owner === null);
const repreluat = rest.ok ? rest.registru.deschide("moarta1", "o9", 2200, 1000) : { ok: false, lease: { epoch: -1 } };
check("restore: epoch continuă (anti-ABA peste crash)", repreluat.ok && repreluat.lease.epoch === 2);
check("snapshot corupt = eroare explicită", !RegistruSesiuni.restaureaza("{nu-json", 0).ok);
check("snapshot versiune necunoscută = eroare",
  !RegistruSesiuni.restaureaza(JSON.stringify({ versiune: 99, sesiuni: [] }), 0).ok);
check("snapshot formă invalidă = eroare",
  !RegistruSesiuni.restaureaza(JSON.stringify({ versiune: 1, sesiuni: [{ rau: true }] }), 0).ok);

// capacitate
const r6 = new RegistruSesiuni({ maxSesiuni: 2 });
r6.deschide("1", "o", 0, 1000); r6.deschide("2", "o", 0, 1000);
check("peste capacitate respins", !r6.deschide("3", "o", 0, 1000).ok);

// pure-fence: fără ceas real / rețea / fs / env în modul
const sursa = readFileSync(new URL("../src/concurrent-sessions.ts", import.meta.url).pathname, "utf8");
check("pure-fence: zero Date.now/random/timer/fetch/fs/env",
  !/Date\.now|Math\.random|setTimeout|setInterval|fetch\(|node:fs|process\.env/.test(sursa));

console.log(`\nconcurrent-sessions: ${pass} trecute, ${fail} picate`);
process.exit(fail ? 1 : 0);
