
import assert from "./assert-shim.ts";
import { bionicSpanuri, bionicMarkdown } from "../src/bionic-reading.ts";
import { classifyIntent, resolveFromInventory } from "../src/intent.ts";
let n=0; const check=(name:string,cond:boolean,extra="")=>{n++;assert.ok(cond,`${name} ${extra}`);console.log(`ok ${n} - ${name}`);};
// 3 bionic NFD: s + U+0326 (s cu virgula) + "coala" cu a-breve NFD
const nfd="s\u0326coala\u0306 mare";
const seg=bionicSpanuri(nfd,{intensitate:0.5});
const joined=seg.map(s=>s.text).join("");
check("NFD: join == NFC",joined===nfd.normalize("NFC"),JSON.stringify(seg));
check("NFD: niciun segment se termina cu baza fara semn combinat",seg.every(s=>!/s$/.test(s.text)||s.text==="s"&&false),JSON.stringify(seg));
check("NFD: primul segment ingrosat contine s cu virgula intreg",seg[0].ingrosat&&seg[0].text.includes("\u0219"),JSON.stringify(seg));
// 4 URL punctuatie finala neprotejata
const seg2=bionicSpanuri("vezi (https://exemplu.ro/pagina). gata");
check("URL: niciun segment ingrosat contine URL",seg2.every(s=>!s.ingrosat||!s.text.includes("https://")),JSON.stringify(seg2));
check("URL: join pastreaza textul",seg2.map(s=>s.text).join("")==="vezi (https://exemplu.ro/pagina). gata",JSON.stringify(seg2));
// 4 astral: slice pe codepoint, nu jumatate de pereche surogat
const seg3=bionicSpanuri("\u{1D518}nicode mare",{intensitate:0.1});
check("astral: primul segment e litera intreaga",seg3[0].ingrosat&&seg3[0].text==="\u{1D518}",JSON.stringify(seg3));
check("astral: join pastreaza textul",seg3.map(s=>s.text).join("")==="\u{1D518}nicode mare",JSON.stringify(seg3));
// 5 intent cleanApp repetat
const i1=classifyIntent("deschide deepseek te rog acum");
check("intent: te rog acum taiat repetat",i1.kind==="app"&&i1.appName==="deepseek"&&i1.packageName==="com.deepseek.chat",JSON.stringify(i1));
const i2=classifyIntent("deschide aplicatia whatsapp acum te rog repede");
check("intent: lant politete in aplicatia X",i2.appName==="whatsapp"&&i2.packageName==="com.whatsapp",JSON.stringify(i2));
// 6 resolveFromInventory gol
check("inventar: appName gol => undefined",resolveFromInventory("",[{label:"",package_name:"x.y"}])===undefined);
check("inventar: appName spatii => undefined",resolveFromInventory("   ",[{label:"",package_name:"x.y"},{label:"DeepSeek",package_name:"com.deepseek.chat"}])===undefined);
check("inventar: normal neatins",resolveFromInventory("deepseek",[{label:"DeepSeek",package_name:"com.deepseek.chat"}])?.package_name==="com.deepseek.chat");
check("intent: deschide te rog singur nu e app gol",classifyIntent("deschide te rog").kind!=="app",JSON.stringify(classifyIntent("deschide te rog")));
console.log(`pi17-bionic-intent: ${n}/${n}`);
