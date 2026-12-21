import assert from "./assert-shim.ts";
import { bionicMarkdown, bionicSpanuri } from "../src/bionic-reading.ts";

let n = 0;
const v = (cond: unknown, mesaj: string) => { assert.ok(cond, mesaj); n++; };

// Implicit 0.5: jumătate (rotunjit în sus) din fiecare cuvânt.
v(bionicMarkdown("memoria contează") === "**memo**ria **cont**ează", "îngroșare implicită");
v(bionicMarkdown("aici, acum!") === "**ai**ci, **ac**um!", "punctuația păstrată");

// Intensitate reglabilă.
v(bionicMarkdown("memorie", { intensitate: 0 }) === "memorie", "intensitate 0 = nimic");
v(bionicMarkdown("memorie", { intensitate: 1 }) === "**memorie**", "intensitate 1 = tot cuvântul");
v(bionicMarkdown("memorie", { intensitate: 0.25 }) === "**me**morie", "intensitate 0.25");
assert.throws(() => bionicMarkdown("x", { intensitate: 2 })); n++;

// Bloc de cod sărit integral.
const cuCod = "înainte\n```ts\nconst memoria = 1;\n```\ndupă";
const rezCod = bionicMarkdown(cuCod);
v(rezCod.includes("```ts\nconst memoria = 1;\n```"), "bloc cod neatins");
v(!rezCod.includes("**const**"), "codul nu e îngroșat");

// Cod inline, comandă și URL sărite.
v(bionicMarkdown("rulează `bun test` acum").includes("`bun test`"), "cod inline neatins");
const comanda = bionicMarkdown("pasul următor:\n$ bun run test/x.ts\napoi verifici");
v(comanda.includes("$ bun run test/x.ts"), "linie comandă neatinsă");
v(bionicMarkdown("vezi https://exemplu.ro/pagina acum").includes("https://exemplu.ro/pagina"), "URL neatins");

// Span-uri structurate: reconstrucția dă textul original.
const text = "memoria contează `cod` mult";
const spanuri = bionicSpanuri(text);
v(spanuri.map((s) => s.text).join("") === text, "span-urile reconstruiesc textul");
v(spanuri.some((s) => s.ingrosat && s.text === "memo"), "span îngroșat prezent");
v(spanuri.every((s, i) => i === 0 || s.ingrosat !== spanuri[i - 1].ingrosat), "span-uri comprimate");

console.log(`OK bionic-reading: ${n} verificări`);
