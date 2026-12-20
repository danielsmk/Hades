"""Cristal din corectie, testat pe trecut.

O corectie a lui Lord devine regula-candidat (pattern interzis / cerut).
Regula e rulata retroactiv pe episoadele trecute (held-out): fiecare episod
are verdictul real (used/ignored/asked-again). Cardul arata unde regula ar
fi ajutat (ar fi prins un raspuns ignorat/corectat) si unde ar fi stricat
(ar fi blocat un raspuns folosit). Promovarea cere certificat: ajutor > 0
si stricaciune == 0, sau raport explicit acceptat de Lord. Nimic nu se
aplica automat.
"""
from __future__ import annotations
import json, re, sys
from dataclasses import dataclass, field

@dataclass
class Rule:
    name: str
    forbid: str = ""          # regex: raspunsul care contine asta e respins
    require: str = ""         # regex: raspunsul trebuie sa contina asta
    source_correction: str = ""

@dataclass
class Episode:
    text: str
    outcome: str              # used | ignored | asked-again
    id: str = ""

def rule_fires(rule: Rule, text: str) -> bool:
    """True daca regula ar fi respins acest raspuns."""
    if rule.forbid and re.search(rule.forbid, text, re.I):
        return True
    if rule.require and not re.search(rule.require, text, re.I):
        return True
    return False

def backtest(rule: Rule, episodes: list[Episode]) -> dict:
    helped, hurt, neutral = [], [], []
    for ep in episodes:
        fires = rule_fires(rule, ep.text)
        if fires and ep.outcome in ("ignored", "asked-again"):
            helped.append(ep.id or ep.text[:60])
        elif fires and ep.outcome == "used":
            hurt.append(ep.id or ep.text[:60])
        else:
            neutral.append(ep.id or ep.text[:60])
    cert = len(helped) > 0 and len(hurt) == 0
    return {"rule": rule.name, "helped": helped, "hurt": hurt,
            "neutral_count": len(neutral), "episodes": len(episodes),
            "certificate": cert,
            "verdict": "PROMOVABIL" if cert else "RESPINS la gate"}

def card(result: dict) -> str:
    lines = [f"Cristal: {result['rule']}",
             f"Ar fi ajutat: {len(result['helped'])} | Ar fi stricat: {len(result['hurt'])}"
             f" | Episoade: {result['episodes']}",
             f"Verdict: {result['verdict']}"]
    if result["hurt"]:
        lines.append("Strica: " + ", ".join(result["hurt"][:5]))
    return "\n".join(lines)

if __name__ == "__main__":
    data = json.load(sys.stdin)
    rule = Rule(**data["rule"])
    eps = [Episode(**e) for e in data["episodes"]]
    print(card(backtest(rule, eps)))
