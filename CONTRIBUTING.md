# Contributing to Hades

Hades grows **patch-first**. Features never land directly on the core;
they arrive as a patch that can be verified before it is applied.

## The patch format

Every contribution is a package containing:

1. A unified patch (`<name>.patch`)
2. The modified/new files, in their target paths
3. `SHA256SUMS` covering every file in the package
4. Tests that run green **before** integration
5. A README stating honestly what the patch does **not** contain yet

## Rules

- **Certificate or it does not land.** A change must show numbers:
  tests passing, a held-out check, no regressions. "It should work"
  is not evidence.
- **Anti-slop.** Every module/skill needs an exact trigger, a worked
  example, a runnable verification command, a rejection criterion,
  and a held-out eval. Catalogues copied from elsewhere are rejected.
- **Ponytail.** Must it exist? Already in the codebase? Stdlib?
  Native feature? Installed dependency? One line? The minimum that
  works. Never cut validation, security, accessibility, or error
  handling to be brief.
- **Timeout = refusal.** Anything that waits for a human decision
  refuses on timeout; it never defaults to yes.
- **Honest state.** Say whether a thing is automatic, manual, or
  waiting on a trigger. Installed is not automated.
- **No secrets, no personal data** in patches, tests, or fixtures.
  Tokens travel through secure entry only, never in chat or code.
- **UI** follows `DESIGN.md` (monochrome premium): direction and
  anti-slop filter stay separate documents.

## Workflow

1. Open an issue describing the mechanism and what it beats.
2. Submit the patch package (format above) as a pull request.
3. CI/tests must be green; a maintainer verifies the hash and the
   held-out evidence.
4. Integration happens only after explicit maintainer approval.

## Tests

```bash
cd hades
python3 -m unittest discover -p "*_test.py"
```
