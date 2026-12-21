import time, unittest
from fact_ttl import Fact, expired_report

class TestFactTTL(unittest.TestCase):
    def test_fresh_within_ttl(self):
        f = Fact("pret 10", "volatil", learned_at=time.time() - 60)
        self.assertEqual(f.state(), "PROASPAT")
    def test_expired_after_ttl(self):
        f = Fact("pret 10", "volatil", learned_at=time.time() - 7200)
        self.assertEqual(f.state(), "EXPIRAT")
        self.assertTrue(f.needs_reverify())
    def test_permanent_never_expires(self):
        f = Fact("nume Lord", "permanent", learned_at=0)
        self.assertEqual(f.state(), "PROASPAT")
    def test_say_marks_expired(self):
        f = Fact("program azi", "zi", learned_at=time.time() - 90000)
        self.assertIn("EXPIRAT", f.say())
        g = Fact("program azi", "zi")
        self.assertNotIn("EXPIRAT", g.say())
    def test_report(self):
        now = time.time()
        facts = [Fact("a", "volatil", now - 7200), Fact("b", "zi", now),
                 Fact("c", "permanent", 0)]
        r = expired_report(facts, now)
        self.assertEqual((r["total"], r["expired"], r["fresh"]), (3, 1, 2))
        self.assertEqual(r["to_reverify"], ["a"])
    def test_unknown_category_refused(self):
        with self.assertRaises(ValueError):
            Fact("x", "etern")

if __name__ == "__main__":
    unittest.main()
