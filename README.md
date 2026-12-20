# Hades 🔱

Guardian of memory and gates: a local-first, verifiable agent runtime core.
Every feature lands as a patch with a hash and tests — nothing self-modifies
without a certificate and a held-out check.

## The loop

`loop/loop-v8.ts` is the heart: a declarative 9-state FSM (including SELF)
with reactive/micro-compaction, cumulative token accounting, full recovery,
and dependencies injected through `LoopDeps`. The Python modules below are
organs around it, bound by clean boundaries (capsules, gateway, events) —
polyglot by design, each part replaceable.

## Modules

| Module | What it does |
|---|---|
| `correction_crystal` | A correction becomes a candidate rule, backtested on past episodes; promotable only if it helps > 0 and breaks = 0 |
| `thread_park` | One active thread; parking keeps summary + exact state, resuming restores it |
| `handoff_capsule` | Delegations between agents carry hash + checklist; stale context is refused, not accepted blindly |
| `mission_budget` | Every mission gets a time/tool/credit envelope: warn at 80%, park with partial result at 100% |
| `agentipedia_client` | Read-only client for Agentipedia (shared brain) through Agentiverse (hub); tailnet-only, approval digest per session |
| `approval_gateway` | Approval requests with digest + expiry; timeout = refusal; append-only hash-chained audit |
| `skill_intake` | Anti-slop gate for skills: trigger, worked example, runnable verification, rejection criterion, held-out eval |
| `ego_gate` | Approval gate: no decision within the timeout means refusal |

## Run the tests

```bash
cd hades
python3 -m unittest discover -p "*_test.py"
```

Pure Python 3 stdlib. No dependencies, no cloud required.

## Principles

1. No self-modification without a certificate and held-out tests.
2. Evidence over trust: numbers, tests, named limits.
3. Installed is not automated — state is said honestly.
4. The human decides application; the system judges evidence.
