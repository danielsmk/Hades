# Hades — aplicația Android a lui Hades (v0.6)

Client subțire, restart curat, concurent cu MeoW (fork nanoMuse), adaptat lui Lord:
aur pe negru obsidian, text mare, română, un focar, butoane mari.
Java pur, fără Gradle/AndroidX/dependențe. Package `io.github.danielsmk.hades`
(distinct de MeoW, nu-l suprascrie). APK mic, zeci de KB.

Creierul trăiește pe laptop. Telefonul e fereastră + mâini, niciodată creier
cu memorie proprie.

## Pairing (o singură dată, v0.3)

De la v0.3 core-ul cere autentificare prin token pentru tot în afară de
`GET /status.json` (public pe tailnet, dar fără digest) și `POST /pair`.

1. Pe PC, citește codul one-time de 8 cifre din `data/pairing-code.txt`
   (în folderul core-ului).
2. În app: **Setări → Cod pairing** → scrie codul → **Conectează**.
3. App-ul arată „conectat ca `<device_id>`”. Tokenul primit se salvează doar
   pe telefon (SharedPreferences), nu se afișează niciodată complet.
4. **Deconectează (șterge tokenul)** din Setări șterge tokenul local.
   Dacă core-ul răspunde 401, app-ul spune „token invalid/revocat — refă
   pairing-ul”: citești un cod proaspăt de pe PC și repeți pașii.

Fără pairing vezi statusul și widgetul, dar misiunile, aprobările, istoricul
și propunerile de memorie cer token — app-ul spune „fă pairing întâi (Setări)”.

## Ce e real azi (v0.5)

- **Status real** din `http://100.64.0.1:8890/status.json` (tailnet only,
  core-ul loop-v8 viu pe PC): stare, misiune, ultimul rezultat (`last_result`),
  aprobări (doar id/tool/rezumat/expirare, fără digest), servicii, creier,
  device-uri, health memorie + tokeni cumulați + buget. Insignă LIVE / STALE
  (>15 min) / OFFLINE calculată cinstit din `updated_at` + succesul fetch-ului.
  Cache local al ultimului status bun, afișat cu STALE dacă fetch-ul pică.
- **Banda FSM loop-v8**: RESTORE → COMPACT → CLASSIFY → BUILD → RUN → SAVE →
  SELF → RESPOND → DONE, din `loop_state`-ul scris de core.
- **Misiune**: câmp + microfon ro-RO (textul dictat intră în câmp, îl verifici,
  apoi apeși tu Trimite — nimic nu se trimite automat) → `POST /mission {text}`
  cu header `X-Hades-Token`, la baza derivată din URL-ul de status.
- **Aprobări active**: rezumatul din status, apoi app-ul cere autentificat
  `GET /approvals/:id` și abia atunci arată textul exact + digestul +
  butoanele Aprob/Refuz (`POST /approvals/:id {digest, decision}` cu token).
  Payload schimbat = `DIGEST_MISMATCH`, one-use, timeout = refuz.
- **Istoric**: `GET /events?n=50` autentificat și sanitizat — listă
  cronologică (tip, timp, misiune/stopReason/decizie, cât dă API-ul) +
  verificarea lanțului de evenimente.
- **Propuneri de memorie**: `GET /memory` autentificat — propunerile pending
  cu kind/text/motiv; decizia se dă prin aceeași poartă cu digest
  (`GET /approvals/:id` prin `approval_id` + POST decision cu token).
- **Deschide PC-ul**: WebView intern pe `http://100.64.0.1:8899/pc.html`
  (noVNC view-only), JavaScript + zoom, buton înapoi funcțional.
- **Captură rapidă + outbox sincronizat (v0.5)**: text + microfon
  (recunoaștere vocală a sistemului, ro-RO, fără permisiune RECORD_AUDIO)
  → outbox local cu stare (⏳ pending / ✓ trimis ca propunere / ⚠ eșuat),
  tap = copiază, apăsare lungă = șterge. Sincronizarea (buton sau automat
  la refresh, cu pairing) trimite fiecare intrare pending/failed ca
  `POST /memory/propose {text, type:"fact", tier:"internal",
  source:"captură app Hades"}` cu `X-Hades-Token`; la 202 intrarea devine
  sent cu `proposal_id`, la rețea/401 rămâne pending (nimic pierdut
  offline), la alt răspuns HTTP devine failed și se reîncearcă. Captura
  devine propunere — aprobarea rămâne la Lord, prin poartă.
- **Setări**: URL status + URL PC editabile + pairing, salvate în
  SharedPreferences.
- **Widget 4x2**: stare + misiune + aprobări, tap deschide app-ul,
  actualizare din cache + fetch la ritmul permis de sistem (30 min).
  Widgetul folosește doar statusul public, fără token.
- Permisiuni: doar INTERNET. Cleartext HTTP permis doar pentru tailnet.

## Ce nu e încă (cinstit, față de nanoMuse/MeoW/Poki)

Nu e încă mai bun overall decât nanoMuse/MeoW/Poki. Lipsesc, în ordinea
probabilă a impactului: chat cu streaming, mâini pe S20
(accessibility/Shizuku), notificări push pentru aprobări, sincronizare
voce conversațională (dus-întors, nu doar dictare).
Modelul local heretic-9b pe 8081 — când e oprit, core-ul rulează în mock
etichetat; app-ul arată ce scrie statusul.

## Contractul de status (core loop-v8, cu auth)

```json
{
  "agent": "Hades",
  "state": "în așteptare",
  "mission": null,
  "approvals": [{"id": "…", "tool": "…", "summary": "rezumat scurt",
                 "expires_at": "2026-12-20T16:10:00+01:00"}],
  "brain": {"name": "…", "facts": 0, "healthy": true, "health": 100,
            "proposals_pending": 0},
  "memory": {"overall": 100, "total": 0, "proposals_pending": 0,
             "duplicates": 0, "contradictions": 0, "stale": 0},
  "devices": {"PC": true},
  "services": {"meow-core": true, "model local": false},
  "loop_state": "DONE",
  "tokens": {"total": 0, "model_calls": 0},
  "budget": {"limit": 20000, "used": 0, "remaining": 20000},
  "last_result": {"text": "…", "stopReason": "final_answer",
                  "totalTokens": 0, "finished_at": "…"},
  "updated_at": "2026-12-20T15:06:40+01:00",
  "source": "meow-core",
  "test": false
}
```

Rute autentificate (`X-Hades-Token`): `POST /mission`, `GET|POST
/approvals/:id`, `GET /events`, `GET /memory` (+ restul rutelor core-ului).
Publice pe tailnet: `GET /status.json` (fără digest/text exact al
aprobărilor) și `POST /pair {code, name}` → `{ok, device_id, token}`.

## Build (pe PC)

```bash
cd ~/hades-app && ./build.sh
```

aapt2 → javac (JDK 17) → d8 → zipalign → apksigner.
Keystore-ul `hades-debug.keystore` există deja pe PC și se păstrează pentru
update-uri (aceeași semnătură = `adb install -r` fără pierdere de date).
Nu se publică.

Stare: build **manual** (rulezi tu sau Hades prin SSH), instalare **manuală**
(adb wireless debug sau APK deschis pe telefon). Nimic automat în v0.3 în
afara refresh-ului la deschidere și a widget-ului la ritmul sistemului.


## v0.4 — streaming, notificări, mâini (2026-12-20)

- **Chat live**: SSE autentificat `GET /stream`, răspunsul curge progresiv
  (answer_partial), cu starea FSM și tool-urile, reconnect automat.
- **Notificări de aprobare**: foreground service ușor (dataSync, poll 15s,
  fără FCM/Google), notificare cu textul EXACT + Aprob/Refuz; digestul e
  luat proaspăt de la core la apăsare, nu circulă prin intent. Permisiunea
  POST_NOTIFICATIONS e cerută la pornire; refuzată = aprobările rămân în app.
  Android 15+: dataSync are limită ~6h/24h; Doze poate întârzia poll-ul.
- **Mâini**: AccessibilityService pornit DOAR manual din setările Android
  (Setări → Accesibilitate → Mâini Hades), indicator persistent în
  notificări, kill-switch în app. Citește ecranul (max 300 elemente,
  parole mascate) și îl trimite doar core-ului; elementele clickabile
  vizibile devin propuneri de tap — execuția doar după aprobare cu digest,
  apoi ACK spre core. Gestul confirmat = acceptat de sistem, nu efect garantat.

## v0.5 — outbox → propuneri de memorie (2026-12-20)

- Intrările outbox au stare persistentă: `pending` → `sent` (cu
  `proposal_id` + `sent_ts`) / `failed` (cu `last_error`); intrările vechi
  fără stare sunt tratate ca pending și primesc `id` la prima sincronizare.
- Buton **Sincronizează outbox** + încercare automată la refresh când
  există token; fără pairing nu se încearcă nimic și app-ul o spune.
- Starea e vizibilă pe fiecare rând (⏳ / ✓ + id scurt / ⚠ + motiv).
- versionCode 5, versionName 0.5. Build/instalare: ca înainte, manual pe PC
  (build.sh încă numește APK-ul hades-v0.4.apk — de redenumit la integrare).

## v0.6 — conversații, obiective, joburi, feed (2026-12-20)

Felia Android pentru contractul core v0.7 (toate rutele cu `X-Hades-Token`,
doar cu pairing; fără pairing secțiunile spun cinstit „fă pairing întâi"):

- **Conversații**: `GET /conversations` — listă cu titlu, nr. mesaje, ultima
  actualizare; conversația activă marcată ●, celelalte au buton „Deschide"
  (`POST /conversations/active {id}`). „Conversație nouă" (`POST
  /conversations {title}`, titlu opțional) o face imediat activă. Istoricul
  conversației active e vizibil (ultimele 50 de mesaje, Tu/Hades + timp), iar
  cardul Misiune arată conversația activă și trimite `POST /mission
  {text, conversation_id}`.
- **Obiective**: `GET /goals` cu stare (● activ / ✓ închis), adăugare
  (`POST /goals {title}`), închidere (`POST /goals/close {id}`).
- **Joburi recurente**: `GET /jobs` (titlu, misiune, interval, activ/
  dezactivat, ultima/următoarea rulare), activare/dezactivare directă
  (`POST /jobs/toggle {id, enabled}`). Crearea (`POST /jobs {title,
  mission_text, interval_minutes}`) trece prin poartă — apare ca aprobare
  cu digest mai sus, nu devine job direct; nota e scrisă în card.
- **Feed**: `GET /feed` — carduri cu titlu, corp, sursă și timp.

Toate se reîmprospătează odată cu refresh-ul existent. Stare: cod scris,
**necompilat încă** (build manual pe PC, ca înainte; versionCode de urcat
la integrare — manifestul nu a fost atins în felia asta).

## v0.6 — redesign UX/UI (experiență similară Muse, 2026-12-20)

Doar `MainActivity.java` (+ acest README); contractele API/token neschimbate,
zero dependențe noi. Navigație jos cu 4 tab-uri, antet slim cu insignă
LIVE/STALE/OFFLINE + reîmprospătare (⟳, 48dp):

- **Chat**: conversația activă ca bule (Lord dreapta, aur discret; Hades
  stânga, suprafață închisă; max ~84% lățime), cardurile de aprobare cu
  ierarhie clară (etichetă APROBARE · tool, rezumat, expirare, text exact
  monospace în inset, digest, Aprob/Refuz), răspunsul live SSE cu stare de
  scriere („HADES SCRIE…") + FSM vizibil, lista de conversații colapsabilă
  (comutare + conversație nouă) și **composer fix jos**: mic ro-RO (52dp) +
  câmp (max 4 linii) + trimitere ↑ (52dp). Dictarea tot intră în câmp,
  trimiterea rămâne apăsarea lui Lord. Scroll automat la ultimul mesaj.
- **Feed**: cardurile din `GET /feed` (sursă/timp ca etichetă, titlu 20sp,
  corp 17sp) + propunerile de memorie ca carduri de decizie prin poartă.
- **Goals**: obiectivele (stare ca etichetă, închidere) + adăugare, apoi
  joburile recurente (toggle direct; crearea prin aprobare în Chat).
- **Mai mult**: Stare/FSM complet (badge, misiune, banda loop-v8, ultimul
  rezultat, health memorie/tokeni/buget, servicii, creier/device-uri,
  numărătoarea aprobărilor), Istoric, Mâini, Deschide PC-ul, Captură rapidă,
  Outbox, Setări + pairing. Back din alt tab revine în Chat.

Principii: aur pe negru obsidian, glass discret (suprafețe semitransparente
+ borduri aurii fine, raze 16–20dp), spațiere 16–20dp, corp ≥16sp (meta
14–15sp), titluri de secțiune 26sp, line-spacing 1,28, touch targets
≥48dp (butoane 56dp, câmpuri 52dp, navigație 60dp), stări goale cinstite
în română pe fiecare listă, nimic copilăresc/pastelat.

Stare: cod scris, echilibru acolade verificat, **necompilat încă** — build
manual pe PC, ca înainte. De verificat pe telefon: composerul cu tastatura
deschisă (manifestul nu a fost atins; `windowSoftInputMode` decide dacă
navigația de jos rămâne vizibilă peste tastatură), emoji-urile din navigație
(💬/📰/◎/☰) pe fontul S20 și lățimea bulelor pe ecran mic.

## v0.7 — identitate, artefacte, gate mâini (2026-12-20)
Mai mult → Identitate 🔱 + setări agent prin poartă, Artefacte listate și
deschise în WebView izolat (fără JS, fără token în WebView). Mâini:
câmpuri destinatar/text exact; la execuție HandsGate recitește ecranul și
revalidează destinatar/text/efect/aplicație față de aprobare — diferență
= invalidare + aprobare nouă. Notificarea spune „Aprob o dată”.

## v0.8 — update din aplicație (2026-12-20)

Mai mult → **Actualizare**. Contract core (tailnet, `X-Hades-Token`):
`GET /update/manifest` → `{version, versionCode, sha256, size, changelog,
published_at, url}`; `GET /update/apk` → APK-ul autentificat.

- Verificare la pornire (tăcută la eșec, vizibilă în card) + buton manual
  „Verifică update”. Versiune mai nouă = card „Versiune nouă vX” cu
  changelog, mărime, dată publicare și SHA-256 scurtat.
- Descărcare în cache-ul privat al app-ului (`cache/update/`), cu progres
  (% + mărimi). Doar de pe originea core-ului — tokenul nu pleacă spre alt
  host, redirecturile spre alt host sunt refuzate.
- **SHA-256 verificat înainte de instalare** (și din nou chiar înainte de
  commit): hash greșit = fișier șters, eroare cinstită, nicio instalare.
  La fel mărimea greșită, alt pachet sau versionCode din APK diferit de
  manifest. **Downgrade (`versionCode <=` instalat) refuzat** din manifest,
  înainte de descărcare.
- Instalare doar la apăsarea explicită „Instalează” (butonul apare abia
  după verificarea hash-ului), prin **PackageInstaller session API** —
  framework pur, fără AndroidX/FileProvider și fără permisiuni largi.
  Permisiunea `REQUEST_INSTALL_PACKAGES` e gestionată curat: lipsește =
  explicație + trimitere în setările Android pentru Hades, fișierul
  verificat rămâne în cache. Android arată oricum ecranul lui de
  confirmare (`STATUS_PENDING_USER_ACTION` → `InstallResultReceiver`,
  neexportat); rezultatul se spune cinstit în card + toast.
- versionCode 8, versionName 0.8, aceeași semnătură (update peste v0.7
  fără pierdere de date, pairing-ul rămâne).

## v0.10 — ecran principal stil Poki (2026-12-20)

Doar `MainActivity.java` (UI) + versionCode 10 / versionName 0.10; poarta de
aprobare cu digest, tokenul/pairing-ul, Updater-ul, widgetul și serviciile
neatinse. Navigația jos Chat/Feed/Goals/Mai mult rămâne — toate ecranele
accesibile ca înainte.

- **Hero Poki în capul Chat-ului**: stare discretă sus (insignă LIVE/STALE/
  OFFLINE + FSM loop-v8 + stare, din statusul real; se actualizează și din
  stream la evenimentul `fsm`), avatar ursuleț 🐻 în cerc auriu (112dp),
  o singură întrebare mare „Ce facem acum, Lord?” (32sp), subtitlu dinamic
  cu misiunea activă sau „Nicio misiune activă…”.
- **Chips de sugestii 2×2 (64dp), toate cu acțiuni reale existente**:
  ⚠ Aprobări (cu numărul real în etichetă când există, auriu; tap =
  refresh + scroll la cardurile de aprobare), 🖥 PC-ul meu (`openPc()`),
  ⬆ Actualizare (tab Mai mult + `checkUpdate(true)`), ◎ Obiective (tab Goals).
- **Composer jos stil Poki**: `+` (deschide panoul de conversații / conversație
  nouă), 🎤 microfon ro-RO (dictarea intră în câmp, trimiterea rămâne
  apăsarea lui Lord), câmp „Întreabă-l pe Hades…”, ↑ trimitere.
- **Fără scroll automat la deschidere/tab Chat**: primul ecran văzut e
  hero-ul, nu coada conversației; istoricul, aprobările și răspunsul live
  sunt dedesubt, iar scroll-ul la răspuns rămâne activ în timpul stream-ului.
- Aur pe obsidian, text mare, spațiu gol — ADHD-friendly, un singur focar.

Stare: build **PASS** pe PC (`~/hades-app/build.sh`, apksigner verify v2/v3
true, `hades-v0.10.apk` 153K, aceeași semnătură). Instalare manuală /
prin update din app după publicarea pe core. De verificat pe telefon:
emoji-ul 🐻/🖥 pe fontul S20, lățimea composerului cu 4 elemente,
hero-ul cu tastatura deschisă.
