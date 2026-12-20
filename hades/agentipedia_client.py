"""Hades client Agentipedia prin Agentiverse (read-only).

Agentipedia = brain-ul comun (GBrain pe PC-ul lui Lord, PGLite, MCP).
Agentiverse = serverul hub prin care Hades ajunge la el, doar pe tailnet.

Reguli (patch-first, neaplicat inca):
- DOAR citire: recall/search. Scrierea e refuzata in cod, nu doar in intentie.
- Endpointul trebuie sa fie pe tailnet (100.64.0.0/10 sau *.ts.net);
  altfel refuz inainte de orice cerere. Loopback doar cu flag explicit de dev.
- Prima citire dintr-o sesiune cere aprobare pe digest (hash endpoint+scope);
  refuzul sau exceptia aprobatorului = nicio cerere nu pleaca.
- Timeout = refuz (nu retry orb, nu rezultat partial prezentat ca intreg).
- Fiecare rezultat poarta provenienta: endpoint, digest, moment, sursa.
- Tokenul NU sta in acest fisier: vine din formularul securizat la integrare
  si e pasat in constructor; nu e logat niciodata.
"""
from __future__ import annotations

import hashlib
import ipaddress
import json
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass, field

TAILNET_NET = ipaddress.ip_network("100.64.0.0/10")
SCOPE = "agentipedia:read-only"


class Refused(Exception):
    """Citirea a fost refuzata (endpoint, aprobare sau timeout)."""


def is_tailnet_endpoint(url: str, allow_loopback: bool = False) -> bool:
    host = urllib.parse.urlparse(url).hostname or ""
    if host.endswith(".ts.net"):
        return True
    try:
        ip = ipaddress.ip_address(host)
    except ValueError:
        return False
    if ip in TAILNET_NET:
        return True
    return bool(allow_loopback and ip.is_loopback)


def approval_digest(endpoint: str) -> str:
    return hashlib.sha256(f"{endpoint}|{SCOPE}".encode()).hexdigest()


@dataclass
class RecallResult:
    items: list
    provenance: dict = field(default_factory=dict)


class AgentipediaClient:
    """Client read-only. `approver(digest, summary) -> bool` e poarta;
    `transport(url, headers, timeout) -> bytes` e injectabil pentru teste."""

    def __init__(self, endpoint: str, approver, token: str | None = None,
                 timeout: float = 10.0, transport=None,
                 allow_loopback: bool = False):
        self.endpoint = endpoint.rstrip("/")
        self.approver = approver
        self._token = token
        self.timeout = timeout
        self.transport = transport or self._urllib_transport
        self.allow_loopback = allow_loopback
        self._approved_digest: str | None = None

    # --- poarta ---------------------------------------------------------
    def _gate(self) -> str:
        if not is_tailnet_endpoint(self.endpoint, self.allow_loopback):
            raise Refused(f"endpoint in afara tailnet-ului: {self.endpoint}")
        digest = approval_digest(self.endpoint)
        if self._approved_digest == digest:
            return digest
        summary = (f"Prima citire Agentipedia prin Agentiverse\n"
                   f"endpoint: {self.endpoint}\nscope: {SCOPE}\ndigest: {digest}")
        try:
            ok = bool(self.approver(digest, summary))
        except Exception as exc:  # timeout/eroare la poarta = refuz
            raise Refused(f"aprobarea a esuat: {exc}") from exc
        if not ok:
            raise Refused("aprobare refuzata la poarta")
        self._approved_digest = digest
        return digest

    # --- transport ------------------------------------------------------
    def _urllib_transport(self, url: str, headers: dict, timeout: float) -> bytes:
        req = urllib.request.Request(url, headers=headers, method="GET")
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return resp.read()

    def _get(self, path: str, params: dict) -> RecallResult:
        digest = self._gate()
        url = f"{self.endpoint}{path}?{urllib.parse.urlencode(params)}"
        headers = {"Accept": "application/json"}
        if self._token:
            headers["Authorization"] = f"Bearer {self._token}"
        try:
            raw = self.transport(url, headers, self.timeout)
        except (TimeoutError, urllib.error.URLError, OSError) as exc:
            raise Refused(f"timeout/transport, citire refuzata: {exc}") from exc
        try:
            payload = json.loads(raw.decode())
        except (ValueError, UnicodeDecodeError) as exc:
            raise Refused(f"raspuns nevalid de la Agentiverse: {exc}") from exc
        items = payload.get("items", payload) if isinstance(payload, dict) else payload
        return RecallResult(items=items, provenance={
            "source": "Agentipedia via Agentiverse",
            "endpoint": self.endpoint,
            "approval_digest": digest,
            "scope": SCOPE,
            "fetched_at": time.time(),
        })

    # --- API read-only --------------------------------------------------
    def recall(self, query: str, limit: int = 10) -> RecallResult:
        return self._get("/recall", {"q": query, "limit": limit})

    def search(self, query: str, limit: int = 10) -> RecallResult:
        return self._get("/search", {"q": query, "limit": limit})

    def write(self, *args, **kwargs):
        raise Refused("client read-only: scrierea in Agentipedia nu trece pe aici")

    put = write
    delete = write
