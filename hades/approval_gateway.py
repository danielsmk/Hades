"""Approval gateway: aprobarile ego_gate ajung pe telefon ca carduri Da/Nu.

Core-ul publica o cerere cu digest (hash al actiunii exacte) si expirare.
Telefonul intoarce decizia legata de digest: daca actiunea s-a schimbat
intre timp, decizia nu se aplica. Timeout = refuz. Fiecare eveniment intra
in audit log append-only cu hash-chain (fiecare linie leaga hash-ul anterior).
Transportul real core<->telefon NU e aici: gateway-ul e transport-agnostic,
publica/primeste dict-uri JSON-abile.
"""
from __future__ import annotations
import hashlib, json, time, uuid
from dataclasses import dataclass, field

def action_digest(action: str, payload: dict) -> str:
    raw = action + "|" + json.dumps(payload, sort_keys=True)
    return hashlib.sha256(raw.encode()).hexdigest()

@dataclass
class ApprovalRequest:
    action: str
    summary: str
    payload: dict = field(default_factory=dict)
    ttl_seconds: float = 120
    id: str = field(default_factory=lambda: uuid.uuid4().hex[:12])
    created_at: float = field(default_factory=time.time)
    decision: str | None = None  # "approved" | "refused" | "expired"

    @property
    def digest(self) -> str:
        return action_digest(self.action, self.payload)

    @property
    def expires_at(self) -> float:
        return self.created_at + self.ttl_seconds

    def to_card(self) -> dict:
        """Ce vede telefonul: rezumat + digest scurt + expirare."""
        return {"id": self.id, "action": self.action, "summary": self.summary,
                "digest": self.digest, "digest_short": self.digest[:8],
                "expires_at": self.expires_at}

class AuditLog:
    """Append-only, hash-chain: linia n contine hash-ul liniei n-1."""
    def __init__(self):
        self.lines: list[dict] = []

    def append(self, event: str, data: dict) -> dict:
        prev = self.lines[-1]["hash"] if self.lines else "0" * 64
        body = {"event": event, "data": data, "prev": prev, "at": time.time()}
        body["hash"] = hashlib.sha256(
            json.dumps(body, sort_keys=True).encode()).hexdigest()
        self.lines.append(body)
        return body

    def verify(self) -> bool:
        prev = "0" * 64
        for line in self.lines:
            if line["prev"] != prev:
                return False
            body = {k: line[k] for k in ("event", "data", "prev", "at")}
            if hashlib.sha256(json.dumps(body, sort_keys=True).encode()).hexdigest() != line["hash"]:
                return False
            prev = line["hash"]
        return True

class ApprovalGateway:
    def __init__(self):
        self.pending: dict[str, ApprovalRequest] = {}
        self.audit = AuditLog()

    def publish(self, action: str, summary: str, payload: dict | None = None,
                ttl_seconds: float = 120) -> dict:
        req = ApprovalRequest(action, summary, payload or {}, ttl_seconds)
        self.pending[req.id] = req
        self.audit.append("published", {"id": req.id, "digest": req.digest})
        return req.to_card()

    def decide(self, request_id: str, digest: str, approved: bool,
               now: float | None = None) -> dict:
        now = now or time.time()
        req = self.pending.get(request_id)
        if req is None:
            return {"verdict": "UNKNOWN"}
        if req.decision is not None:
            return {"verdict": "ALREADY_DECIDED", "decision": req.decision}
        if now > req.expires_at:
            req.decision = "expired"
            self.audit.append("expired", {"id": req.id})
            return {"verdict": "REFUSED_TIMEOUT"}
        if digest != req.digest:
            self.audit.append("digest_mismatch", {"id": req.id})
            return {"verdict": "REFUSED_DIGEST"}
        req.decision = "approved" if approved else "refused"
        self.audit.append("decided", {"id": req.id, "decision": req.decision})
        return {"verdict": "APPROVED" if approved else "REFUSED"}

    def sweep_expired(self, now: float | None = None) -> int:
        """Timeout = refuz, explicit, pentru cererile fara raspuns."""
        now = now or time.time()
        n = 0
        for req in self.pending.values():
            if req.decision is None and now > req.expires_at:
                req.decision = "expired"
                self.audit.append("expired", {"id": req.id})
                n += 1
        return n
