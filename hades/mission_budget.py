"""Buget de misiune cu frana eleganta.

Fiecare misiune are un plic: timp, apeluri de tool, credite estimate.
La 80% din oricare dimensiune: avertizare. La 100%: misiunea se parcheaza
cu rezultat partial si stare de reluare, nu moare fara rezumat si nu arde
context pana la capat. Limita o pune Lord inainte.
"""
from __future__ import annotations
import time
from dataclasses import dataclass, field

@dataclass
class Budget:
    max_seconds: float = 600
    max_tool_calls: int = 50
    max_credits: float = 100.0
    warn_at: float = 0.8

@dataclass
class MissionBudget:
    budget: Budget = field(default_factory=Budget)
    started_at: float = field(default_factory=time.time)
    tool_calls: int = 0
    credits: float = 0.0
    partial_result: str = ""
    _warned: bool = False

    def spend(self, tool_calls: int = 0, credits: float = 0.0,
              partial_result: str = "") -> dict:
        self.tool_calls += tool_calls
        self.credits += credits
        if partial_result:
            self.partial_result = partial_result
        return self.status()

    def fractions(self, now: float | None = None) -> dict:
        now = now or time.time()
        b = self.budget
        return {"time": (now - self.started_at) / b.max_seconds,
                "tools": self.tool_calls / b.max_tool_calls,
                "credits": self.credits / b.max_credits}

    def status(self, now: float | None = None) -> dict:
        fr = self.fractions(now)
        worst = max(fr.values())
        if worst >= 1.0:
            state = "PARCHEAZA"
        elif worst >= self.budget.warn_at:
            state = "AVERTIZEAZA"
            self._warned = True
        else:
            state = "OK"
        return {"state": state, "fractions": {k: round(v, 3) for k, v in fr.items()},
                "partial_result": self.partial_result,
                "resume": {"tool_calls": self.tool_calls, "credits": self.credits}}
