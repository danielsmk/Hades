"""Fapte cu termen de valabilitate: memoria stie cand a expirat.

Un fapt memorat volatil nu ramane adevar curent la nesfarsit. Fiecare
categorie are un TTL; dupa expirare faptul e marcat EXPIRAT si cere
reverificare in loc sa fie spus ca adevar. Faptele permanente nu expira.
"""
from __future__ import annotations
import time
from dataclasses import dataclass, field

TTL_SECONDS = {
    "volatil": 3600,          # 1 ora: preturi, stare, vreme
    "zi": 86400,              # 1 zi: program, disponibilitate
    "saptamana": 7 * 86400,   # 1 saptamana: planuri, cozi
    "permanent": None,        # nu expira: identitate, preferinte
}

@dataclass
class Fact:
    text: str
    category: str = "zi"
    learned_at: float = field(default_factory=time.time)
    source: str = ""

    def __post_init__(self):
        if self.category not in TTL_SECONDS:
            raise ValueError(f"categorie necunoscuta: {self.category}")

    def age(self, now: float | None = None) -> float:
        return (now or time.time()) - self.learned_at

    def state(self, now: float | None = None) -> str:
        ttl = TTL_SECONDS[self.category]
        if ttl is None:
            return "PROASPAT"
        return "EXPIRAT" if self.age(now) > ttl else "PROASPAT"

    def needs_reverify(self, now: float | None = None) -> bool:
        return self.state(now) == "EXPIRAT"

    def say(self, now: float | None = None) -> str:
        """Cum se spune faptul: expirat = marcat, nu adevar curent."""
        if self.needs_reverify(now):
            return f"[EXPIRAT, de reverificat] {self.text}"
        return self.text

def expired_report(facts: list[Fact], now: float | None = None) -> dict:
    now = now or time.time()
    expired = [f for f in facts if f.needs_reverify(now)]
    return {"total": len(facts), "expired": len(expired),
            "fresh": len(facts) - len(expired),
            "to_reverify": [f.text for f in expired]}
