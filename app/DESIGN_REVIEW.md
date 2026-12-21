# Design review — Feed / Obiective / Mai mult (v0.18)

Direcția (în `DESIGN.md`): monocrom premium tip ChatGPT, #000 fundal,
#212121 suprafețe, buton plin alb, culoare doar pentru status, iconițe
vectoriale. Filtrul (în `UI_RULES.md`) e separat de direcție.

- DECIZIE: starea activă în nav = pastilă #212121 cu hairline #2F2F2F + etichetă albă bold + iconiță albă; inactiv = transparent, gri #8F8F8F | MOTIV: diferența doar de alpha/culoare din v0.17 nu era evidentă dintr-o privire; pastila e suprafața deja folosită în sistem, fără culoare nouă.
- DECIZIE: ierarhie tipografică unică pe cele 3 tab-uri — titlu pagină 30sp bold, secțiune 20sp bold, titlu card 18sp bold, corp 16–17sp, meta 14–15sp | MOTIV: în v0.17 fiecare secțiune avea 26sp (titlul paginii concura cu subsecțiunile) și titlurile de card variau 18–24sp.
- DECIZIE: eyebrow-ul (sursă/tip) devine gri #A8A8A8, nu alb | MOTIV: albul bold concura cu titlul cardului; culoarea rămâne doar pentru status (activ verde, eroare roșu).
- DECIZIE: suprafețe aliniate — card și item-card radius 20, butoane pastilă completă (radius 999, min 56dp), câmpuri radius 16 | MOTIV: DESIGN.md cere card 20 / pill 999; v0.17 amesteca radius 14/16/18/20.
- DECIZIE: scot emoji-ul 🔱 44sp din cardul Identitate | MOTIV: direcția cere iconițe vectoriale, niciun emoji-iconiță; identitatea stă în text, nu în chrome.
- DECIZIE: „Goals” devine „Obiective” ca titlu de pagină | MOTIV: nav-ul spune deja Obiective; UI-ul e în română.
- DECIZIE: fără redesign Home, fără animații noi, fără funcții core noi; conținutul și acțiunile existente se păstrează | MOTIV: lotul e finisare de coerență pe 3 tab-uri, nu extindere de scope.
- DECIZIE: evenimentele interne loop:* nu se afișează brut în Istoric; stream-urile consecutive se colapsează în „Hades răspunde…” cu număr grupat, final_answer devine „Misiune încheiată”, brutul stă doar în „Diagnostic tehnic” explicit | MOTIV: jurnalul brut (zeci de loop:provider:stream) e slop tehnic în fața utilizatorului; starea umană spune ce s-a întâmplat, diagnosticul păstrează detaliul la cerere.

## v0.21 — „Mai mult” ca hub, meniuri legate între ele

- DECIZIE: „Mai mult” devine hub cu 8 rânduri (iconiță, titlu, stare vie, chevron) grupate în Hades / Pe telefon / Aplicație; fiecare meniu are pagina lui cu antet și înapoi | MOTIV: pagina veche avea 13 carduri într-o singură derulare (actualizare, identitate, setări agent, artefacte, stare, istoric, mâini, PC, captură, outbox, setări, pairing); utilizatorul căuta prin scroll, nu prin structură.
- DECIZIE: subtitlurile din hub spun starea reală (versiune + „update disponibil", LIVE/STALE/OFFLINE, mâini active/oprite, număr de capturi nesincronizate, conectat/neconectat) | MOTIV: un meniu care nu spune ce e în el obligă la deschidere; culoarea rămâne doar pentru status (verde activ, roșu eroare).
- DECIZIE: ~20 de locuri care spuneau doar „fă pairing întâi (Mai mult → Setări)” duc acum direct la Conectare: stările goale au buton „Conectează telefonul”, iar acțiunile blocate (trimite misiune, sincronizează, citește ecranul…) arată toast și deschid pagina | MOTIV: text mort care trimite utilizatorul să navigheze singur într-un meniu care nici nu mai exista ca „Setări”.
- DECIZIE: badge-ul LIVE din antet deschide Stare (și reîmprospătează, ca înainte); chip-ul de update deschide Actualizare; „Mai mult” apăsat din nou întoarce la hub | MOTIV: aceleași destinații trebuie să fie ajungibile din mai multe locuri, cu același rezultat.
- DECIZIE: Back închide sub-pagina înainte de tab; tab-ul „Mai mult” își păstrează pagina deschisă la schimbarea tab-urilor; ecranele WebView (PC, artefact) se întorc exact unde erau | MOTIV: back previzibil, fără reset silențios al stivei (nav-stack integrity).
- DECIZIE: „Deschide PC-ul” devine rând în hub; „Reîmprospătează” se mută sus în Stare | MOTIV: două butoane izolate la coada paginii nu aveau context.
- DECIZIE: scot ⏳ ⚠ ✓ din starea outbox-ului (text: În așteptare / Eșuat / Trimis), ▴▾ din „Conversații” (chevron vectorial) și „←” din butoanele Înapoi (iconiță vectorială) | MOTIV: UI_RULES.md — fără glife din font ca iconiță; starea rămâne spusă în text, nu doar prin culoare.
- DECIZIE: nicio funcție, câmp sau acțiune eliminată; toate câmpurile (`updateStatusView`, `statusBox`, `outboxBox` …) sunt aceleași obiecte, doar mutate pe pagina lor | MOTIV: lotul e structură de navigație, nu scope nou.
- NEVERIFICAT: aplicația nu a fost compilată și nici rulată pe dispozitiv în această sesiune (fără Android SDK); verificat doar sintaxa și rezolvarea simbolurilor proprii. De făcut pe PC: `./build.sh`, screenshot pe S20 (411dp) pentru hub și fiecare sub-pagină, și măsurat ținte tactile ≥ 48dp.

## v0.21 — remix Chat (ecranul principal)

- DECIZIE: monocromul din DESIGN.md e renunțat pentru Chat; fundal negru cald (#0B0B0F → #241611), un singur accent ember #FF5A1F | MOTIV: cerința utilizatorului (remix, direcție îndrăzneață). Restul aplicației (Mai mult, Feed, Obiective) încă respectă monocromul până decide altfel.
- DECIZIE: marca e un pătrat rotunjit ember cu tridentul negru, singurul bloc plin de culoare pe ecran; halo-ul și inelul pulsant sunt scoase | MOTIV: un singur punct de focalizare, fără efecte decorative.
- DECIZIE: titlul „Bună seara, Lord." în serif bold 38sp, aliniat la stânga, cu tracking -0.02; întrebarea 28sp gri #8A8A8A | MOTIV: ierarhie editorială; serif contrastează cu restul sans-ului de sistem.
- DECIZIE: „Aprobări" devine chip ember (text și contur ember pe fond ember foarte închis) | MOTIV: e singura acțiune care cere decizie; accentul o trage spre ea.
- DECIZIE: intrare eșalonată (alpha + 18dp, 90ms între elemente, 460ms) pentru marcă, salut, întrebare și chip | MOTIV: un singur moment orchestrat la deschidere, nu animații împrăștiate.
- NEVERIFICAT: nu e compilat și nu e văzut pe S20. Contrastul ember pe negru și lățimea serif-ului pe 411dp trebuie verificate.
