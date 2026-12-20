"""Parcarea de fire: un singur fir activ, restul nu se pierd.

Un fir parcat pastreaza: titlu, rezumat de un rand, starea exacta de
reluare (ultimul mesaj, misiune, aprobari pendinte) si motivul parcarii.
Reluarea restaureaza starea, nu reconstruieste din rezumat. Un singur fir
activ odata: activarea altuia parcheaza automat curentul.
"""
from __future__ import annotations
import json, time
from dataclasses import dataclass, field, asdict

@dataclass
class Thread:
    id: str
    title: str
    summary: str = ""
    state: dict = field(default_factory=dict)
    parked_at: float = 0.0
    park_reason: str = ""

class ThreadPark:
    def __init__(self):
        self.active: Thread | None = None
        self.parked: dict[str, Thread] = {}

    def activate(self, thread: Thread) -> Thread | None:
        """Activeaza firul; parcheaza curentul. Intoarce firul parcat, daca exista."""
        displaced = None
        if self.active and self.active.id != thread.id:
            displaced = self.park(self.active, reason="alt fir activat")
        self.parked.pop(thread.id, None)
        self.active = thread
        return displaced

    def park(self, thread: Thread, reason: str = "") -> Thread:
        thread.parked_at = time.time()
        thread.park_reason = reason
        if not thread.summary:
            thread.summary = thread.title[:80]
        self.parked[thread.id] = thread
        if self.active and self.active.id == thread.id:
            self.active = None
        return thread

    def resume(self, thread_id: str) -> Thread:
        if thread_id not in self.parked:
            raise KeyError(f"fir necunoscut: {thread_id}")
        thread = self.parked[thread_id]
        self.activate(thread)
        return thread

    def list_parked(self) -> list[dict]:
        return [{"id": t.id, "title": t.title, "summary": t.summary,
                 "parked_at": t.parked_at, "reason": t.park_reason}
                for t in sorted(self.parked.values(),
                                key=lambda x: x.parked_at, reverse=True)]

    def to_json(self) -> str:
        return json.dumps({"active": asdict(self.active) if self.active else None,
                           "parked": [asdict(t) for t in self.parked.values()]},
                          ensure_ascii=False)
