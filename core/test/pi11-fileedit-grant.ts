import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os"; import { join } from "node:path";
import { proposeEdit, FileEditError } from "../src/file-edit.ts";
import { scopePermis } from "../src/expiring-grant.ts";
let p=0,f=0; const ck=(n:string,c:boolean)=>{c?p++:f++;console.log(c?" ok":" FAIL",n)};
const dir=mkdtempSync(join(tmpdir(),"pi11-")); writeFileSync(join(dir,"a.txt"),"salut lume\n");
let cod=""; try{proposeEdit(dir,"a.txt","lume","a\0b")}catch(e){cod=e instanceof FileEditError?e.code:"altul"}
ck("9 newText NUL refuzat NON_UTF8",cod==="NON_UTF8");
ck("9 fisier neatins",readFileSync(join(dir,"a.txt"),"utf8")==="salut lume\n");
ck("10 scope .. refuzat",scopePermis(["a:b"],"a:b/../x")===false);
ck("10 scope // refuzat",scopePermis(["fisiere:citire:/proiect"],"fisiere:citire:/proiect//secret")===false);
ck("10 sub-scope normal permis",scopePermis(["a:b"],"a:b:c")===true);
ck("10 scope punct segment refuzat",scopePermis(["a:b"],"a:b/./x")===false);
console.log(`pi11-fileedit-grant ${p}/${p+f}`); if(f)process.exit(1);
