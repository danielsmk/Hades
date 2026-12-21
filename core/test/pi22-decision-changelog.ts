#!/usr/bin/env bun
import { creeazaCoada, adaugaDecizie, deciziiParcate } from "../src/decision-queue.ts";
import { genereazaChangelog } from "../src/changelog.ts";
let passed=0, failed=0;
const check=(n:string,c:boolean,d="")=>{if(c){passed++;console.log(`  ✓ ${n}`)}else{failed++;console.log(`  ✗ ${n} ${d}`)}};
let coada=creeazaCoada();
coada=adaugaDecizie(coada,{id:"d1",titlu:"Unu",misiuniDeblocate:2,creatLaMs:1000}).coada;
coada=adaugaDecizie(coada,{id:"d2",titlu:"Doi",misiuniDeblocate:1,creatLaMs:2000}).coada;
check("6 parcate NaN gol", deciziiParcate(coada,NaN).length===0, JSON.stringify(deciziiParcate(coada,NaN)));
check("6 parcate Infinity gol", deciziiParcate(coada,Infinity).length===0);
check("6 parcate valid 1", deciziiParcate(coada,5000).length===1);
const ch=genereazaChangelog([{titlu:"X",problema:"Y",hash:"h1",teste:["a"],netestat:"voce română" as any}],{acum:Date.UTC(2026,11,21)});
check("7 netestat string raportat", ch.intrari[0].netestat.includes("voce română"), ch.intrari[0].netestat);
check("7 netestat string nu nimic declarat", ch.intrari[0].netestat!=="nimic declarat");
const ch2=genereazaChangelog([{titlu:"X",problema:"Y",hash:"h1",teste:["a"],netestat:["offline"]}],{acum:Date.UTC(2026,11,21)});
check("7 netestat array neschimbat", ch2.intrari[0].netestat.includes("offline"));
console.log(`pi22-decision-changelog: ${passed} passed, ${failed} failed`);
process.exit(failed?1:0);
