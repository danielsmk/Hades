"""Capsula de predare: delegari intre agenti verificabile.

O capsula leaga: cine trimite, cui, sarcina, hash-ul contextului,
checklist-ul de acceptare si unde se intoarce rezultatul. La retur,
hash-ul se reverifica: daca contextul s-a schimbat intre timp,
rezultatul e marcat STALE, nu acceptat orb.
"""
from __future__ import annotations
import hashlib, json, time, uuid
from dataclasses import dataclass, field, asdict

def context_hash(context: str) -> str:
    return hashlib.sha256(context.encode()).hexdigest()

@dataclass
class Capsule:
    from_agent: str
    to_agent: str
    task: str
    context: str
    checklist: list[str] = field(default_factory=list)
    return_to: str = ""
    id: str = field(default_factory=lambda: uuid.uuid4().hex[:12])
    created_at: float = field(default_factory=time.time)

    @property
    def hash(self) -> str:
        return context_hash(self.context + "|" + self.task)

    def to_markdown(self) -> str:
        checks = "\n".join(f"- [ ] {c}" for c in self.checklist)
        return (f"# Capsula {self.id}\n"
                f"from: {self.from_agent}\nto: {self.to_agent}\n"
                f"task: {self.task}\nhash: {self.hash}\n"
                f"return-to: {self.return_to or self.from_agent}\n\n"
                f"## Context\n{self.context}\n\n## Checklist\n{checks}\n")

def verify_return(capsule: Capsule, current_context: str,
                  checklist_done: list[bool]) -> dict:
    stale = context_hash(current_context + "|" + capsule.task) != capsule.hash
    complete = len(checklist_done) == len(capsule.checklist) and all(checklist_done)
    return {"id": capsule.id, "stale": stale, "checklist_complete": complete,
            "verdict": "STALE" if stale else ("ACCEPTAT" if complete else "INCOMPLET")}
