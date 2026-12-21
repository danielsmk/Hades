# Hades 🔱

Agent AI personal, local-first, guvernat prin porți de aprobare. Executorul produce dovezi, auditorul declară succesul.

## Structură
- `core/` — runtime TypeScript + Bun: loop cu FSM, memorie guvernată proposal-first, porți cu digest, sesiuni concurente, jurnal de idempotency, validare strictă a evenimentelor, multi-provider (local implicit, cloud doar explicit).
- `app/` — aplicația Android: chat, aprobări cu text exact, mâini prin AccessibilityService cu poartă, PRoot shell, browser, update în aplicație cu hash verificat.
- `loop/` — inima loop-v8. `hades/` — modulele patch-first inițiale.

## Stare
- Improvements integrate prin debate Hades↔pi, fiecare TDD roșu→verde + held-out. Cifrele curente stau în certificatul hades-tdd din ultimul commit, nu aici — README-ul nu îmbătrânește la fiecare patch.
- Certificat hades-tdd: PASS. Suită completă verde, typecheck strict 0.
- Regula patch-first: feature-urile vin ca patch + fișiere + SHA-256 + teste; integrarea doar după aprobare + certificat.

## Principii
- Memorie: vault Markdown = adevăr, indexuri secundare rebuildable, scriere proposal-first.
- Securitate: token per device, digest legat de conținut, fail-closed, secretele nu se stochează.
- Onestitate: starea se spune automat / manual / așteaptă trigger. Instalat ≠ automatizare.

## Rulare
Core: `cd core && bun install && bun run src/index.ts` (vezi `core/README.md`).
App: `cd app && ./build.sh` (vezi `app/README.md`). Adresele implicite sunt placeholder-uri tailnet, setează-le pe ale tale.
