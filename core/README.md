# meow-core — Hades v0.6

Felia verticală din planul de restart (2026-12-20), la cererea lui Lord.
Core TS+Bun peste **loop-v8** (bucla lui Lord, copia curățată în `src/loop.ts`;
originalul din `~/workspace/tools/loop-v8/` e neatins), zero dependențe
runtime (`bun:sqlite` e built-in). Telefoanele sunt ferestre; creierul
trăiește pe laptop.

**v0.6 = MemoryHub**: memorie comună între clienți (scope-uri
read/propose/approve, manifest handshake), pi ca client MCP real
(`memory_recall/memory_propose/memory_manifest`, cloud → confidential
withheld), punte inversă `delegate_to_pi` prin poarta cu digest (pi
read-only, raport în buclă), CLI `hades-mem`, outbox app sincronizat ca
propuneri. Plan împărțit pe muncitori:
`goals/.../files/plan-memoryhub-2026-12-20.md`.

**v0.4 = cele 8 optimizări Hades↔pi**, alese de Lord „Aplică toate 8, în
ordinea convenită”: auth per device, context real 8K, tăieri cod mort,
store cu index + checkpoint, crash-consistency, FTS5, mock îngrădit,
buget zilnic + bi-temporal.

## Ce merge, dovedit

`bun run test` (model mock forțat, date temporare):
**memorie 22/22 + smoke 30/30 + optimizări 70/70 + android 21/21 + memoryhub 37/37 + delegate 8/8**. Typecheck strict:
**0 erori** (`bun run typecheck`).

- misiune read-only prin buclă; write fără aprobare blocat la timeout;
  digest greșit `409 DIGEST_MISMATCH`; digest corect execută exact
  conținutul aprobat; one-use; ieșire din sandbox refuzată
- **auth**: 401 fără token pe toate rutele nepublice; pairing one-time;
  digest absent din `/status.json`; secret absent din `data/` (grep = 0);
  rotație omoară tokenul vechi; revocare funcționează; token `cloud` cu
  `?caller=local` nu vede confidential
- **context**: istoric mare declanșează compaction dovedit (contor în status)
- **store**: recall pur (zero scrieri), health cache, trunchierea
  event-log-ului detectată (`reason: truncated`), rotație la 10MB;
  bench 500 amintiri: p95 status ~0,3ms, p95 recall ~9ms (după warm-up)
- **crash**: misiuni `queued`/`running`/`approved_pending_exec` reluate la
  boot fără pierdere/dublare; după execuția restaurată bucla continuă
  până la `final_answer` fără să ceară din nou scrierea
- **FTS5**: held-out 50 parafrazări RO top-1: lexical **40/50** → +FTS5
  BM25 **43/50**
- **mock**: re-probe automat, revenire la local, episoade marcate
  `veracity: mock` + provenance, alertă în status
- **buget/bi-temporal**: reset la schimbarea zilei; `as_of` trecut găsește
  faptul vechi, prezent pe cel nou

## Auth + pairing (interfața fixă pentru app)

Publice (doar tailnet): `GET /` (PWA), `GET /status.json` (aprobări doar
`id/tool/summary/expires_at`, fără digest/text), `POST /pair`.
**Toate celelalte rute cer token**: header `X-Hades-Token: <token>`
(acceptat și `Authorization: Bearer <token>`), altfel `401`.

- La boot, dacă nu există niciun device activ, codul one-time de 8 cifre e
  în `data/pairing-code.txt` (0600). `POST /pair {code, name?, scope?}` →
  `{ok, device_id, token}`; codul se consumă. Scope: `"local"` (implicit)
  sau `"cloud"`; caller-ul pentru tier derivă exclusiv din scope.
- Tokenul e stocat **doar ca hash SHA-256** în `data/devices.json` (0600),
  cu `id, name, scope, created_at, last_seen, revoked`.
- `POST /pairing-code` (auth local) regenerează cod pentru device nou.
- `POST /devices/rotate` (auth) → token nou, vechiul mort.
  `POST /devices/revoke {device_id}` (auth; alt device doar de pe local).
  `GET /devices` (auth) listă fără token/hash.
- `GET /approvals/:id` (auth) → detaliul complet cu digest+text.
  `POST /approvals/:id {digest, decision}` cere auth + digest.
- `GET /events?n=` (auth) → payload sanitizat (type/mission_id/lungimi,
  fără output/text de tool); și pe disc evenimentele sunt sanitizate.
- PWA: câmp de pairing, token în `localStorage`, header pe toate
  fetch-urile, aprobări cu digest luat din `GET /approvals/:id`.

## Arhitectură

- `src/loop.ts` — copia loop-v8 curățată (1915 → ~1180 linii): tăiate
  parsarea `[TOOL:...]`, verify bash/edit, fixBashCommand, INTENT_PATTERNS
  EN, micro-compaction, resultSink (înlocuit de cap de output 8000 în
  core), reactive compaction (overflow = fatal cinstit), injecția
  mid-turn, sesiunile/checkpoint-ul nefolosite, strategiile default
  (core-ul le injectează), PAD-ul inventat din SELF (rămâne
  surprisal/rpe/note). FSM RESTORE→…→DONE neschimbat.
- `src/core.ts` — LoopDeps reale + poartă + misiuni persistate + event log.
  Stări explicite de misiune în `data/state.json`, scrise **înainte** de
  efect: `queued|running|awaiting_approval|approved_pending_exec|done|error`.
  La boot: `approved_pending_exec` se execută idempotent + continuare;
  `running` fără aprobare pending se repune în coadă **o dată** (marcat
  `resumed`; a doua cădere = `error`); coada FIFO persistată.
  Context: fereastră din env (implicit 8192), `charsPerToken 2.5`,
  compaction la `0.65×window`, keepRecent ~1500, reserve ~1024,
  `maxOutputTokens = clamp(window/4, 512, 2048)`.
  Event log JSONL append pe fd, fără recitire totală, checkpoint
  `{count,last_hash}` în state.json verificat la boot, rotație la 10MB
  (arhivă `.1`, o generație).
- `src/auth.ts` — device-uri + pairing (vezi mai sus).
- `src/memory.ts` — RMF (Markdown + frontmatter, vault = adevăr) cu
  mecanismele lui Lord de pe stick adaptate (Simi scoring/health,
  1-one veracity/RRF/MMR), proposal-first prin poarta cu digest,
  tier+disclosure (confidential doar local; **secret nu stochează text
  nicăieri, doar hash** — nici proposals.json, nici approval, nici events,
  nici FTS). Index în memorie încărcat la boot; health cu cache +
  duplicate incrementale; recall pur (access_count batch, flush periodic /
  la mission end). **FTS5** (`bun:sqlite`, `data/memory-fts.db`, derivat
  rebuildable, în `.gitignore`) ca listă BM25 suplimentară în RRF;
  `MEOW_FTS5=0` îl oprește. **Bi-temporal**: `valid_at`/`invalid_at` în
  frontmatter (migrare cu backup `.bak`: `valid_at=created_at`,
  `invalid_at=valid_until`), supersede setează `invalid_at`,
  `GET /memory/recall?q=&as_of=<ISO>` întoarce faptele valide atunci.
- `src/server.ts` — HTTP Bun + PWA aur-pe-negru.
- Tool-uri: `list_files`, `read_file` (read-only), `write_file` (poartă).
  Sandbox `data/sandbox/`, căi validate, max 64KB, output cap 8000 caractere.

## Model: real vs mock (cinstit)

- Real: OpenAI-compatible, implicit `http://127.0.0.1:8081/v1` + `heretic-9b`.
  La pornire probează `GET /models`; dacă răspunde, `model_mode: local`.
- Mock din eșec (nu forțat): **re-probe la 30s** (`MEOW_REPROBE_MS`),
  revenire automată la local, eveniment la tranziții, `model_alert` în
  status. Episoadele din mock: sursă cu `(mock)`, `veracity: mock`
  (greutate 0,1), niciodată `likely_true`.
- `MEOW_FORCE_MOCK=1`: mock determinist pentru teste, fără re-probe/alertă.

## Rulare

```bash
bun run start            # implicit 127.0.0.1:8890
bun run test             # memorie + smoke + optimizări
bun run typecheck        # tsc strict, 0 erori
```

Env: `MEOW_HOST`, `MEOW_PORT` (8890), `MEOW_DATA_DIR`, `MEOW_SANDBOX_DIR`,
`MEOW_MODEL_BASE_URL`, `MEOW_MODEL`, `MEOW_MODEL_API_KEY`,
`MEOW_FORCE_MOCK=1`, `MEOW_APPROVAL_TIMEOUT_MS` (120000),
`MEOW_CONTEXT_TOKENS` (8192), `MEOW_BUDGET_DAILY` (200000, reset zilnic),
`MEOW_REPROBE_MS` (30000), `MEOW_FTS5=0` (oprește indexul FTS5).

Pe PC rulează ca serviciu systemd user `meow-core.service`, legat **doar**
pe tailnet `100.64.0.1:8890` (nu public, nu 0.0.0.0). După upgrade la
v0.4, primul device se împerechează cu codul din `data/pairing-code.txt`.

API (autentificat, în afară de rutele publice de mai sus):
`POST /mission {"text":"…"}` → 202; `GET /status.json` (public);
`GET /approvals/:id`; `POST /approvals/:id {"digest":"…","decision":"approve"|"reject"}`;
`GET /events?n=50`; `GET /memory`;
`GET /memory/recall?q=…[&as_of=ISO]` (caller din token, `?caller=` ignorat);
`POST /memory/propose {"text":"…","tier":"internal|confidential|secret"}`;
`POST /memory/feedback {"id":"…","useful":true}`;
`POST /pair`, `POST /pairing-code`, `GET /devices`,
`POST /devices/rotate`, `POST /devices/revoke`.

## Limite cinstite (v0.4)

- O misiune rulează odată; restul stau în coadă FIFO persistată.
- Auth = token per device pe tailnet; nu expune portul public. Device
  `cloud` poate aproba cu digest (poarta rămâne digestul + tokenul);
  doar administrarea device-urilor cere scope local. Revocarea ultimului
  device local te lasă fără pairing până la restart (boot regenerează cod).
- Memorie locală în core (RMF + propuneri + FTS5), nu încă MemoryHub/GBrain
  comun între clienți. Fără embeddings: lexical + FTS5 BM25 + RRF + MMR;
  held-out 43/50, nu 50/50.
- Propunerile de memorie expiră la 24h fără decizie (timeout = refuz).
- SELF e semnal simplu (surprisal/rpe), fără PAD calibrat.
- Compaction deterministă extractivă, fără sumarizare LLM; overflow de
  context mid-turn = eroare fatală (fără reactive compaction).
- Crash între execuția tool-ului și marcarea ei poate re-executa scrierea
  la boot (idempotentă, același conținut) și poate produce o continuare
  în plus. Misiunea reluată după crash rulează de la început (fără
  checkpoint de buclă), o singură dată.
- Event log: o singură generație de arhivă la rotație; evenimentele vechi
  (pre-v0.4) pot conține text de aprobare în fișier — cele noi sunt
  sanitizate. Checkpoint-ul rotit în arhiva pierdută nu mai e verificabil.
- Boot cu ~500 amintiri similare poate dura ~1s (index + duplicate + FTS
  rebuild); status/recall după warm-up sunt sub 10ms p95.
- Fără exec/bash, fără mâini pe telefon, fără voce — fazele următoare.


## v0.5 — felii Android (2026-12-20)

- **Streaming SSE**: `GET /stream` (auth token, `?since=` pentru reconnect,
  buffer 300 evenimente, heartbeat 15s): `mission_start`, `fsm`,
  `text_delta`, `answer_partial` (răspunsul final_answer decodat progresiv
  din argumentele JSON incomplete), `tool_execute/result`,
  `approval_created/decided`, `mission_end/error`. Modelul real e chemat cu
  `stream:true` (llama.cpp SSE, usage inclus); server fără SSE = fallback
  JSON întreg. Mock-ul emite și el progresiv, marcat [mock].
- **Mâini device prin poartă**: `POST /device/screen` (auth local; parolele
  mascate și în core), `GET /device/screen`, `POST /device/action
  {action:tap|swipe,x,y,x2?,y2?,label?}` → aprobare cu digest (fără digest
  în răspuns), `GET /device/actions/pending`, `POST
  /device/actions/:id/ack`. Core-ul nu execută pe telefon: aprobarea
  așteaptă poll-ul app-ului (`pending_device`, persistat la restart).

## MemoryHub (v0.6)

- Permisiuni per device: `read/propose/approve/mission/admin`, peste
  scope-ul local/cloud (tier). Pairing acceptă `perms`; implicit local =
  toate, cloud = read+propose. Read-only nu propune; aprobarea cere
  `approve`; digestul pleacă doar spre device cu approve.
- `GET /memory/manifest` handshake (contract 1.0, namespaces, capabilities,
  health, perms client), `GET /memory/proposals` sanitizat per tier,
  `GET /memory/recall?q=&namespace=`, `POST /memory/propose` cu provenance
  forțat `client:<device>` și anchored doar cu approve.
- MCP stdio pentru pi: `bun run src/mcp-memory.ts --url <core> --token-file <0600>`
  (în pi: server `hades-memory`). CLI: `bun run src/cli.ts manifest|recall|propose|proposals`
  cu `HADES_CORE_URL` + `HADES_TOKEN_FILE`. Device nou local:
  `bun run src/admin-device.ts --data <data> --name pi --scope cloud --perms read,propose --token-out <0600>`.
- `delegate_to_pi` (activ cu `MEOW_PI_BIN`, opțional provider/model):
  tool mutabil prin poartă; pi pornește `-p --no-session --tools read` în
  sandbox, timeout dur, evenimente `delegate:started/finished`, raport în
  buclă. Niciodată scriere directă în core/memorie.

## v0.7 — felii Muse-like (2026-12-20)
Conversații separate cu istoric/context propriu, goals+tracking, joburi
programate create prin poarta cu digest (scheduler 20s, rulare în events),
feed proactiv din stare reală cu sursă pe card. Teste: test/features.ts 16/16.
App Hades v0.6: navigație jos Chat/Feed/Goals/Mai mult, bule, composer cu mic.

## v0.8 — web cu poartă, artefacte, identitate, gate mâini TOCTOU (2026-12-20)
Tool-uri `web_search`/`web_fetch`/`github_search` read-only prin poarta cu
digest (interogarea pleacă extern), SSRF blocat inclusiv redirecturi și
DNS rebinding, surse citate; `create_artifact` + store artefacte HTML
sanitizat aur-pe-negru (CSP strict), rute `/artifacts`, `/identity`,
`/settings` (schimbarea prin poartă). Gate mâini: aprobarea leagă
destinatar + text exact + efect; app-ul recitește ecranul la execuție și
revalidează — diferență = invalidare + aprobare nouă, niciodată execuție
pe aprobare veche. Teste: web 66/66, artifacts 38/38, hands-gate 13/13
(TOCTOU 20/20, 0 pe vechi), lot-v08 12/12. App Hades v0.7.

## v0.9 felia A — update din aplicație, partea CORE (2026-12-20)

App-ul se actualizează singur, dar publicarea trece prin poarta cu digest:
nimic nu devine vizibil fără aprobarea lui Lord, downgrade-ul e refuzat de
core (prima linie) și de app. Sursa adevărului: directorul de release-uri
(implicit `data/releases/`, env `MEOW_RELEASES_DIR`, ex. `~/hades-app/releases/`
pe PC) — APK-urile candidate sunt puse acolo de build/deploy, iar
`manifest.json` e scris doar de core, după aprobare.

Contract (toate rutele cer token device, altfel `401`):
- `GET /update/manifest` (perm `read`) → `{ok, version, versionCode, sha256,
  size, changelog, published_at, url:"/update/apk"}`; nimic publicat →
  `404 NO_UPDATE_PUBLISHED`. Hash-ul fișierului e reverificat la servire:
  mismatch → `500 APK_HASH_MISMATCH`, fișier lipsă → `500 APK_MISSING`,
  manifest corupt → `500 MANIFEST_CORRUPT` (zero octeți serviți).
- `GET /update/apk` (perm `read`) → octeții exacți verificați contra
  hash-ului din manifest, `application/vnd.android.package-archive`,
  `content-length`, `content-disposition`, `x-hades-sha256`, `no-store`.
- `POST /update/publish` (perm `admin` + scope `local`, altfel `403`)
  `{version, versionCode, changelog?, file?}` (`file` implicit
  `hades-<version>.apk`, basename `.apk` din directorul de release-uri) →
  `202 {ok, pending_approval, candidate:{version,versionCode,file,sha256,
  size,changelog}, approval:{id,text,expires_at,digest?}}`. sha256 e calculat
  de core din fișier și legat în textul aprobat; aprobarea expiră la 24h
  (timeout = refuz). Erori: `400 VALIDATION`, `404 APK_NOT_FOUND`,
  `413 APK_TOO_LARGE` (>512MB), `409 DOWNGRADE_REFUSED` (versionCode <=
  publicat sau <= o propunere pending). La execuția aprobării se reverifică
  hash-ul fișierului (swap după propunere = nimic publicat) și downgrade-ul
  (ordine inversă de aprobare nu poate coborî versiunea). Aprobarea se dă
  prin ruta existentă `POST /approvals/:id {digest, decision}`.
  Teste: `test/update.ts` 44/44.

## v0.10 — fixuri Gimi 1-3 (2026-12-20)
1. Episodul de misiune: istoric operațional separat (`operational-history.jsonl`, 0600, clasificare operational/confidential), niciodată în vault/recall; fapte doar prin propunere+gate din textul misiunii.
2. `/status.json` public-safe allowlist; `/status` complet doar device local autentificat; mâini granulare `hands.read/propose/execute`, cloud niciodată, ACK/invalidate doar device destinatar.
3. Pairing: TTL 5 min, lock 429 după 5 greșeli (15 min, persistent), privilegii setate de owner la generarea codului, `/pair` ignoră scope/perms cerute.
App v0.9 citește `/status` autentificat. Certificat TDD gimi-fix13: 463/463 + held-out 10/10. Rămân Gimi 4-8 pentru după.

## Recuperare idempotentă (felia 1 lot Hades)

Contract de protocol (harvest din documentația nanoMuse Hub — GPL-3.0,
doar contractul, implementare proprie în `src/operations.ts`): fiecare
operație (misiune, aprobare, acțiune device) are un `operation_id`
persistent, furnizat de client ca cheie de idempotență
(8–128 caractere `[A-Za-z0-9._-]`) sau generat de server (UUID).
ID-ul **nu acordă permisiuni**: decizia de aprobare cere în continuare
digestul exact, inclusiv la replay.

- Acceptare: `operation_id` opțional în `POST /mission`,
  `/device/action`, `/settings`, `/jobs`, `/memory/propose`,
  `/update/publish`. Același ID + același payload = aceeași operație
  (`replayed: true`, fără efect nou); același ID + alt payload =
  `409 IDEMPOTENCY_CONFLICT`, fără efect.
- Status după reconectare: `GET /operations/:id` (perm `read`;
  acceptă și ID-ul legacy de misiune/aprobare). Stări: `queued`,
  `running`, `awaiting_approval`, `approved_pending_exec`, `executing`,
  `pending_device`, `delivered_uncertain`, terminale `done`, `error`,
  `rejected`, `timeout`, `cancelled`, `uncertain`. ID necunoscut =
  `404 state:"unknown"` (livrare incertă, nu „sigur neexecutat").
  Registrul e persistat în `state.json` (v4), inclusiv terminale,
  cu retenție de 1000 de operații terminale; neterminalele nu se
  evacuează. Vederea de status nu expune digestul.
- Anulare pe ID: `POST /operations/:id/cancel` (misiune: perm
  `mission`; aprobare: perm `approve`). Anulabil: misiune în coadă /
  în așteptarea aprobării, aprobare pending / aprobată neexecutată /
  device nelivrată sau livrată-incert (închisă `cancelled` cu
  `effect_uncertain`). `executing` / misiune `running` = `409
  NOT_CANCELLABLE` (nu pretindem anularea a ce a pornit). Anularea
  repetată e idempotentă; anularea nu aprobă nimic.
- No-replay la livrare incertă: poll-ul `GET /device/actions/pending`
  revendică acțiunea o singură dată (`delivered_uncertain`, persistat
  înainte de răspuns) — reconectarea nu o re-livrează, gestul nu se
  dublează; ACK/invalidare/anulare o închid explicit. La fel, starea
  `executing` e persistată înainte de orice efect aprobat: crash în
  `executing` reia doar efectele dovedit idempotente (`write_file`
  același conținut, `memory_proposal`, `settings_update`,
  `update_publish` cu reverificare hash, `job_create` și
  `create_artifact` cu ID determinist); restul (`delegate_to_pi`,
  web/github) devin `uncertain` cu `effect_uncertain`, fără
  re-execuție automată, iar misiunea lor nu se reia.
- Decizie replay: aceeași decizie cu digestul exact după terminal =
  `ok, replayed: true`, fără efect nou; altă decizie sau digest
  greșit = `409`. ACK-ul dublu rămâne `409` (one-use); clientul
  incert întreabă statusul per ID în loc să re-ACK-uiască.

Dovadă: `test/idempotent-recovery.ts` — 100 întreruperi injectate
(înainte de acceptare / după acceptare / după aprobare / după efect,
cu restart de core), 0 efecte duplicate, 100/100 stări finale
identificabile per ID.

## Conector Calendar read-only, până la gate (felia 3, 2026-12-20)

**Goal:** Hades răspunde „ce am azi/mâine” din calendarul real, fără
nicio cale de scriere. **Metrică:** 0 endpoint-uri de date mutabile
(enumerare în manifest), 0 apeluri la provider pe payload alterat sau
fără grant per device, output ≤25 evenimente / ≤8000 caractere,
0 tokenuri/coduri/text de eveniment în loguri, 0 persistență automată
în memorie. Dovadă: `test/connector-calendar.ts` **83/83** (fixture,
0 rețea, 0 credențiale reale).

Ales Calendar, nu Gmail: `gmail.readonly` e scope „restricted” la
Google (verificare + evaluare de securitate pentru uz public) și aduce
corpuri MIME/atașamente; `calendar.events.readonly` e doar „sensitive”,
un singur endpoint `GET .../calendars/{id}/events`, câmpuri structurate.

`src/connector-calendar.ts` e modul **izolat**: 0 rute HTTP montate,
necablat în tool-urile core-ului — coordonatorul îl integrează după
gate. Contract: tool-uri `calendar_list_events` + `calendar_connector_status`;
OAuth Authorization Code + PKCE S256, state one-time legat de device
(TTL 10 min), callback doar loopback; scope unic exact
`calendar.events.readonly` (scope lărgit întors de provider = refuz,
nimic stocat); grant per device (token local/cloud fără grant = refuz;
cloud cere în plus `allow_cloud` explicit la grant); payload allowlist
strict + digest legabil de aprobare (payload alterat după aprobare =
refuz înainte de apel); ieșire minimizată (fără description/organizer/
attendees/htmlLink, summary/location ≤120) marcată `confidential` +
`memory: not_persisted`; loguri doar coduri + contoare. Singurul POST
e schimbul/refresh-ul de token OAuth (control-plane, nu atinge datele);
revocarea la provider nu e implementată (doar ștergere locală).
Tokenurile stau implicit doar în memorie (restart = re-consimțământ).

**Ce lipsește pentru live (Lord + coordonator):** 1) proiect Google
Cloud + activare Google Calendar API; 2) ecran de consimțământ OAuth
(External, utilizator de test = contul lui, scope doar
`calendar.events.readonly`); 3) credențial OAuth tip Desktop app
(client_id/secret prin formular securizat, nu în chat; redirect loopback
`http://127.0.0.1:<port>/oauth/callback`); 4) decizie de gate: unde
persistă refresh tokenul (fișier 0600 criptat / keychain) și dacă
citirea trece prin aprobare cu digest de fiecare dată sau grantul e
aprobarea; 5) cablare în core (rută callback loopback + tool) de către
coordonator, apoi un smoke test real pe calendarul lui.
