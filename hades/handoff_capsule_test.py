import unittest
from handoff_capsule import Capsule, verify_return

def make():
    return Capsule("hades", "pi", "verifica testul", "context v1",
                   checklist=["hash ok", "rezultat scris"])

class TestCapsule(unittest.TestCase):
    def test_hash_stable(self):
        self.assertEqual(make().hash, make().hash)
    def test_accepted_when_fresh_and_complete(self):
        c = make()
        self.assertEqual(verify_return(c, "context v1", [True, True])["verdict"], "ACCEPTAT")
    def test_stale_when_context_changed(self):
        c = make()
        self.assertEqual(verify_return(c, "context v2", [True, True])["verdict"], "STALE")
    def test_incomplete_checklist(self):
        c = make()
        self.assertEqual(verify_return(c, "context v1", [True, False])["verdict"], "INCOMPLET")
    def test_markdown_has_fields(self):
        md = make().to_markdown()
        for f in ("from:", "to:", "task:", "hash:", "return-to:", "- [ ]"):
            self.assertIn(f, md)

if __name__ == "__main__":
    unittest.main()
