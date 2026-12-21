import { porneste } from "../src/glove-mode.ts";
import { DESKTOP_PWA } from "../src/desktop.ts";
import { verifica, egal, raport } from "./harness.ts";

// 11. glove: id cu spatii la capete refuzat (ambiguitate a vs "a ")
let r = porneste([
  { id: "a ", titlu: "Unu", marime: "mica" },
  { id: "a", titlu: "Doi", marime: "mica" },
], 1000);
egal(r.pornit, false, "id 'a ' + 'a' refuzat");
r = porneste([{ id: " a", titlu: "Unu", marime: "mica" }], 1000);
egal(r.pornit, false, "id cu spatiu initial refuzat");
r = porneste([{ id: "a", titlu: "Unu", marime: "mica" }], 1000);
egal(r.pornit, true, "id curat porneste");

// 12. desktop: fara onclick cu id/digest interpolate; data-* + esc complet
verifica(!DESKTOP_PWA.includes(`onclick="decide('`), "fara onclick decide cu string concat");
verifica(DESKTOP_PWA.includes("data-digest"), "butoane cu data-digest");
verifica(DESKTOP_PWA.includes("dataset.digest"), "handler citeste dataset.digest");
verifica(DESKTOP_PWA.includes("&quot;"), "esc scapa ghilimeaua dubla");
verifica(DESKTOP_PWA.includes("&#39;"), "esc scapa apostroful");
raport("pi14-glove-desktop");
