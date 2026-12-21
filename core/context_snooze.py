"""Amânare pe context: cardurile revin o singură dată, la trigger real.

Amâni o aprobare și ea revine când contează: Wi-Fi acasă, PC/relay
online, după apel — nu la oră fixă, nu de zece ori. O singură revenire
la trigger; fără trigger în TTL, cardul expiră cinstit și nu mai
deranjează. Fără reveniri repetate: după revenire sau expirare,
cardul e închis pentru totdeauna pe acest canal.
"""
from __future__ import annotations
import time, uuid
from dataclasses import dataclass, field

TRIGGERS = {"wifi_home", "pc_online", "relay_online", "after_call"}

@dataclass
class SnoozedCard:
    card_id: str
    trigger: str
    ttl_seconds: float = 24 * 3600
    created_at: float = field(default_factory=time.time)
    state: str = "WAITING"  # WAITING | RETURNED | EXPIRED

    def __post_init__(self):
        if self.trigger not in TRIGGERS:
            raise ValueError(f"trigger necunoscut: {self.trigger}")

class ContextSnooze:
    def __init__(self):
        self.cards: dict[str, SnoozedCard] = {}

    def snooze(self, card_id: str, trigger: str,
               ttl_seconds: float = 24 * 3600, now: float | None = None) -> SnoozedCard:
        if card_id in self.cards and self.cards[card_id].state == "WAITING":
            raise ValueError(f"card deja amânat: {card_id}")
        card = SnoozedCard(card_id, trigger, ttl_seconds, now or time.time())
        self.cards[card_id] = card
        return card

    def fire(self, trigger: str, now: float | None = None) -> list[str]:
        """Trigger real: cardurile așteptând pe el revin O SINGURĂ dată."""
        if trigger not in TRIGGERS:
            raise ValueError(f"trigger necunoscut: {trigger}")
        now = now or time.time()
        returned = []
        for card in self.cards.values():
            if card.state != "WAITING" or card.trigger != trigger:
                continue
            if now - card.created_at > card.ttl_seconds:
                card.state = "EXPIRED"
            else:
                card.state = "RETURNED"
                returned.append(card.card_id)
        return returned

    def sweep(self, now: float | None = None) -> list[str]:
        """Expirare cinstită: fără trigger în TTL, cardul moare tăcut."""
        now = now or time.time()
        expired = []
        for card in self.cards.values():
            if card.state == "WAITING" and now - card.created_at > card.ttl_seconds:
                card.state = "EXPIRED"
                expired.append(card.card_id)
        return expired

    def status(self, card_id: str) -> str:
        return self.cards[card_id].state
