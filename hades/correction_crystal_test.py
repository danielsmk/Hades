import unittest
from correction_crystal import Rule, Episode, backtest, rule_fires

EPS = [
    Episode("Iata lista completa cu toate proiectele trimise pana acum", "ignored", "e1"),
    Episode("Nume + link + o linie Diferit", "used", "e2"),
    Episode("Am repetat lista cumulativa din nou", "asked-again", "e3"),
    Episode("Scurt: 3 proiecte noi", "used", "e4"),
]

class TestCrystal(unittest.TestCase):
    def test_forbid_catches_ignored(self):
        r = Rule("fara liste cumulative", forbid=r"lista (completa|cumulativa)")
        res = backtest(r, EPS)
        self.assertEqual(sorted(res["helped"]), ["e1", "e3"])
        self.assertEqual(res["hurt"], [])
        self.assertTrue(res["certificate"])

    def test_hurt_blocks_promotion(self):
        r = Rule("fara liste deloc", forbid=r"lista|proiecte")
        res = backtest(r, EPS)
        self.assertTrue(res["hurt"])
        self.assertFalse(res["certificate"])
        self.assertIn("RESPINS", res["verdict"])

    def test_require_rule(self):
        r = Rule("mereu link", require=r"https?://")
        self.assertTrue(rule_fires(r, "fara link aici"))
        self.assertFalse(rule_fires(r, "vezi https://example.com"))

    def test_no_help_no_certificate(self):
        r = Rule("inutila", forbid=r"xyzzy")
        self.assertFalse(backtest(r, EPS)["certificate"])

if __name__ == "__main__":
    unittest.main()
