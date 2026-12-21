/**
 * Desktop subțire 8a (Gimi): PWA desktop servită de core, același port,
 * fără port public nou. Tokenul NU ajunge în renderer: pairing-ul desktop
 * setează cookie HttpOnly+SameSite=Strict (JS nu-l poate citi), body-ul
 * răspunsului nu conține token, nimic în localStorage/sessionStorage.
 * Mutațiile autentificate prin cookie cer header-ul x-hades-client
 * (CSRF defense peste SameSite=Strict). Aprobările folosesc exact același
 * digest one-use ca Android — suprafața nu schimbă poarta.
 */
export const SESSION_COOKIE = "hades_session";

export const MANIFEST = JSON.stringify({
  name: "Hades — meow-core", short_name: "Hades",
  start_url: "/", scope: "/", display: "standalone",
  background_color: "#050505", theme_color: "#050505",
  icons: [{ src: "/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" }],
});

export const ICON_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><rect width="100" height="100" rx="20" fill="#050505"/><text x="50" y="68" font-size="52" text-anchor="middle" fill="#d4af37" font-family="serif">H</text></svg>`;

// SW: doar shell-ul static; API-ul nu se cache-uiește niciodată (stare vie,
// aprobări one-use — un răspuns cache-uit ar fi o minciună).
export const SERVICE_WORKER = `
const CACHE="hades-shell-v1";
self.addEventListener("install",e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(["/","/manifest.webmanifest","/icon.svg"])));self.skipWaiting();});
self.addEventListener("activate",e=>{e.waitUntil(clients.claim());});
self.addEventListener("fetch",e=>{
  const u=new URL(e.request.url);
  if(e.request.method!=="GET"||!["/","/manifest.webmanifest","/icon.svg"].includes(u.pathname))return;
  e.respondWith(fetch(e.request).then(r=>{const c=r.clone();caches.open(CACHE).then(x=>x.put(e.request,c));return r;}).catch(()=>caches.match(e.request)));
});`;

export const DESKTOP_PWA = `<!doctype html>
<html lang="ro"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<link rel="manifest" href="/manifest.webmanifest">
<link rel="icon" href="/icon.svg">
<meta name="theme-color" content="#050505">
<title>Hades — desktop</title>
<style>
  :root{--bg:#050505;--card:#111;--gold:#d4af37;--ink:#f5e9c9;--mut:#999}
  *{box-sizing:border-box} body{background:var(--bg);color:var(--ink);
    font-family:system-ui,sans-serif;margin:0;padding:20px}
  header{display:flex;align-items:baseline;gap:16px;flex-wrap:wrap}
  h1{color:var(--gold);letter-spacing:3px;margin:0;font-size:26px}
  main{display:grid;grid-template-columns:1fr 1fr;gap:16px;max-width:1200px;margin:16px auto}
  @media(max-width:800px){main{grid-template-columns:1fr}}
  .card{background:var(--card);border:1px solid #d4af3755;border-radius:14px;padding:16px}
  .wide{grid-column:1/-1}
  .fsm{display:flex;flex-wrap:wrap;gap:6px}
  .fsm span{border:1px solid #555;border-radius:999px;padding:4px 10px;font-size:13px;color:var(--mut)}
  .fsm span.on{background:var(--gold);color:#000;font-weight:700;border-color:var(--gold)}
  input,button{font-size:16px;border-radius:10px;padding:11px}
  input{width:100%;background:#000;color:var(--ink);border:1px solid var(--gold);margin:4px 0}
  button{background:var(--gold);color:#000;border:0;font-weight:700;cursor:pointer;margin-top:8px}
  button.no{background:#333;color:var(--ink)} button:focus-visible,input:focus-visible{outline:2px solid var(--gold)}
  pre{white-space:pre-wrap;word-break:break-word}
  .muted{color:var(--mut);font-size:14px}.alert{color:#ff9d5c;font-weight:700}
  kbd{border:1px solid #555;border-bottom-width:2px;border-radius:4px;padding:0 5px;font-size:12px}
</style></head><body>
<header><h1>HADES</h1><span class="muted" id="meta">se încarcă…</span>
<span class="muted" id="live"></span>
<button class="no" id="logout" style="display:none;margin-left:auto" onclick="logout()">Deconectează desktop-ul</button></header>
<main>
<div class="card wide" id="pairing" style="display:none">
  <h3>Pairing desktop</h3>
  <p class="muted">Codul de 8 cifre e în data/pairing-code.txt pe PC (sau generat de un device deja autentificat). Valabil 5 minute, one-time. Sesiunea rămâne în cookie HttpOnly — pagina nu vede niciodată tokenul.</p>
  <input id="pair-code" inputmode="numeric" placeholder="Cod pairing (8 cifre)" autocomplete="one-time-code">
  <input id="pair-name" placeholder="Nume device (ex: desktop)">
  <button onclick="pair()">Conectează desktop-ul</button>
  <p class="muted" id="pair-msg"></p>
</div>
<div class="card"><div class="fsm" id="fsm"></div>
<p id="state"></p><p class="alert" id="alert"></p><p class="muted" id="tokens"></p></div>
<div class="card">
  <input id="mission" placeholder="Misiune pentru Hades…  (Ctrl+K, Ctrl+Enter trimite)">
  <button onclick="send()">Trimite misiunea</button>
  <pre id="result"></pre>
</div>
<div class="card"><h3>Aprobări în așteptare</h3><div id="approvals" class="muted">niciuna</div>
<p class="muted">Același digest one-use ca pe Android: o aprobare decisă pe o suprafață dispare de pe cealaltă, fără execuție dublă.</p></div>
<div class="card"><h3>Memorie</h3><p class="muted" id="memory">…</p><pre id="proposals"></pre>
<button class="no" onclick="newCode()">Cod pairing pentru device nou</button>
<p class="muted" id="new-code"></p></div>
</main>
<script>
const STATES=["RESTORE","COMPACT","CLASSIFY","BUILD","RUN","SAVE","SELF","RESPOND","DONE"];
const esc=(s)=>String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;").replace(/'/g,"&#39;");
// Cookie HttpOnly: browserul îl trimite singur; JS nu are tokenul.
// x-hades-client = dovadă same-origin pentru mutații (CSRF).
const api=(path,opts)=>fetch(path,Object.assign({},opts||{},
  {headers:Object.assign({"x-hades-client":"desktop"},(opts&&opts.headers)||{})}));
let authed=false;
async function pair(){
  const code=document.getElementById("pair-code").value.trim();
  const name=document.getElementById("pair-name").value.trim()||"desktop";
  const r=await fetch("/pair",{method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify({code,name,cookie:true})});
  const body=await r.json().catch(()=>({}));
  document.getElementById("pair-msg").textContent=r.ok?"Conectat.":"Pairing refuzat: "+(body.error||r.status);
  if(r.ok)refresh();
}
async function logout(){await api("/logout",{method:"POST"});refresh();}
async function newCode(){
  const r=await api("/pairing-code",{method:"POST"});
  const body=await r.json().catch(()=>({}));
  document.getElementById("new-code").textContent=r.ok?
    "Cod nou (one-time): "+body.code:"Refuzat: "+(body.error||r.status);
}
async function refresh(){
  let r=await api("/status");
  authed=r.ok;
  const s=authed?await r.json():await (await fetch("/status.json")).json();
  document.getElementById("pairing").style.display=authed?"none":"block";
  document.getElementById("logout").style.display=authed?"block":"none";
  document.getElementById("meta").textContent=
    "model: "+s.model+" ("+s.model_mode+") · memorie: "+s.brain.facts+" episoade · "+s.updated_at;
  document.getElementById("fsm").innerHTML=STATES.map(x=>
    '<span class="'+(x===s.loop_state?"on":"")+'">'+x+"</span>").join("");
  document.getElementById("state").textContent=s.state+(s.mission?": "+s.mission:"");
  document.getElementById("alert").textContent=s.model_alert||"";
  document.getElementById("tokens").textContent=
    "tokeni cumulați: "+s.tokens.total+" · apeluri model: "+s.tokens.model_calls+
    " · buget azi: "+s.budget.used+"/"+s.budget.limit+
    (s.self?" · SELF surprisal "+s.self.surprisal:"");
  if(s.last_result)document.getElementById("result").textContent=s.last_result.text;
  if(s.memory)document.getElementById("memory").textContent=
    "health "+s.memory.overall+"/100 · "+s.memory.total+" amintiri · "+
    s.memory.proposals_pending+" propuneri · "+s.memory.duplicates+" duplicate · "+
    s.memory.contradictions+" contradicții · "+s.memory.stale+" stinse";
  const box=document.getElementById("approvals");
  const approvals=s.approvals||[];
  const n=(s.approvals_count!=null?s.approvals_count:approvals.length);
  if(!n)box.textContent="niciuna";
  else if(!authed)box.textContent=n+" în așteptare — fă pairing ca să le vezi și aprobi.";
  else{
    const details=await Promise.all(approvals.map(async a=>{
      const rr=await api("/approvals/"+a.id);return rr.ok?await rr.json():a;}));
    box.innerHTML=details.map(a=>
      "<pre>"+esc(a.text||a.summary)+"\\ndigest: "+esc((a.digest||"").slice(0,16))+"… expiră "+esc(a.expires_at)+"</pre>"+
      '<button data-id="'+esc(a.id)+'" data-digest="'+esc(a.digest)+'" data-decision="approve">Aprob</button> "+
      '<button class="no" data-id="'+esc(a.id)+'" data-digest="'+esc(a.digest)+'" data-decision="reject">Refuz</button>'
    ).join("<hr>");
  }
  if(authed){
    const mem=await (await api("/memory")).json().catch(()=>({proposals:[]}));
    document.getElementById("proposals").textContent=(mem.proposals||[]).length?
      mem.proposals.map(p=>"["+p.kind+"] "+(p.text||"[secret]")+"\\n  motiv: "+p.reason).join("\\n\\n"):"";
  }
}
async function send(){
  const text=document.getElementById("mission").value.trim();if(!text)return;
  const r=await api("/mission",{method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify({text})});
  if(r.status===401)alert("Fă pairing întâi.");
  document.getElementById("mission").value="";refresh();
}
async function decide(id,digest,decision){
  const r=await api("/approvals/"+id,{method:"POST",headers:{"content-type":"application/json"},
    body:JSON.stringify({digest,decision})});
  if(!r.ok)alert("Refuzat de poartă: "+(await r.text()));
  refresh();
}
// Butoanele de aprobare poartă doar date-* (escapate); handler-ul delegat le citește din dataset.
document.addEventListener("click",e=>{
  const b=e.target&&e.target.closest?e.target.closest("button[data-decision]"):null;
  if(!b)return;
  decide(b.dataset.id,b.dataset.digest,b.dataset.decision);
});
document.addEventListener("keydown",e=>{
  if(e.ctrlKey&&e.key==="k"){e.preventDefault();document.getElementById("mission").focus();}
  if(e.ctrlKey&&e.key==="Enter")send();
});
if("serviceWorker" in navigator)navigator.serviceWorker.register("/sw.js").catch(()=>{});
// SSE autentificat prin cookie; polling doar ca fallback dacă stream-ul cade.
let poll=null;
function startStream(){
  const es=new EventSource("/stream");
  es.onopen=()=>{document.getElementById("live").textContent="● live";
    if(poll){clearInterval(poll);poll=null;}};
  es.onmessage=()=>refresh();
  es.onerror=()=>{document.getElementById("live").textContent="○ polling";
    es.close();if(!poll)poll=setInterval(refresh,3000);
    setTimeout(startStream,15000);};
}
refresh();startStream();setInterval(refresh,15000);
</script></body></html>`;
