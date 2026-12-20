import time, unittest
from approval_gateway import ApprovalGateway

class TestGateway(unittest.TestCase):
    def setUp(self):
        self.g = ApprovalGateway()
        self.card = self.g.publish("send_message", "Trimite catre X",
                                   {"to": "x", "text": "salut"})

    def test_card_has_digest_and_expiry(self):
        self.assertEqual(len(self.card["digest"]), 64)
        self.assertGreater(self.card["expires_at"], time.time())

    def test_approve_with_right_digest(self):
        r = self.g.decide(self.card["id"], self.card["digest"], True)
        self.assertEqual(r["verdict"], "APPROVED")

    def test_refuse(self):
        r = self.g.decide(self.card["id"], self.card["digest"], False)
        self.assertEqual(r["verdict"], "REFUSED")

    def test_digest_mismatch_refused(self):
        r = self.g.decide(self.card["id"], "f" * 64, True)
        self.assertEqual(r["verdict"], "REFUSED_DIGEST")

    def test_timeout_is_refusal(self):
        r = self.g.decide(self.card["id"], self.card["digest"], True,
                          now=self.card["expires_at"] + 1)
        self.assertEqual(r["verdict"], "REFUSED_TIMEOUT")

    def test_double_decision_blocked(self):
        self.g.decide(self.card["id"], self.card["digest"], True)
        r = self.g.decide(self.card["id"], self.card["digest"], False)
        self.assertEqual(r["verdict"], "ALREADY_DECIDED")

    def test_sweep_expires_silence(self):
        n = self.g.sweep_expired(now=self.card["expires_at"] + 1)
        self.assertEqual(n, 1)

    def test_audit_chain_verifies_and_tamper_fails(self):
        self.g.decide(self.card["id"], self.card["digest"], True)
        self.assertTrue(self.g.audit.verify())
        self.g.audit.lines[0]["data"]["digest"] = "tampered"
        self.assertFalse(self.g.audit.verify())

if __name__ == "__main__":
    unittest.main()
