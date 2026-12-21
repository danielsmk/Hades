import unittest
from context_snooze import ContextSnooze

class TestSnooze(unittest.TestCase):
    def test_returns_once_on_trigger(self):
        s = ContextSnooze(); s.snooze("a", "wifi_home", now=1000)
        self.assertEqual(s.fire("wifi_home", now=1100), ["a"])
        self.assertEqual(s.fire("wifi_home", now=1200), [])  # fără repetare
    def test_other_trigger_does_not_return(self):
        s = ContextSnooze(); s.snooze("a", "pc_online", now=1000)
        self.assertEqual(s.fire("wifi_home", now=1100), [])
        self.assertEqual(s.status("a"), "WAITING")
    def test_expires_without_trigger(self):
        s = ContextSnooze(); s.snooze("a", "after_call", ttl_seconds=3600, now=1000)
        self.assertEqual(s.sweep(now=1000 + 3601), ["a"])
        self.assertEqual(s.fire("after_call", now=5000), [])
    def test_trigger_after_ttl_expires_instead(self):
        s = ContextSnooze(); s.snooze("a", "relay_online", ttl_seconds=60, now=1000)
        self.assertEqual(s.fire("relay_online", now=2000), [])
        self.assertEqual(s.status("a"), "EXPIRED")
    def test_unknown_trigger_refused(self):
        s = ContextSnooze()
        with self.assertRaises(ValueError):
            s.snooze("a", "la_ora_9")
    def test_double_snooze_refused(self):
        s = ContextSnooze(); s.snooze("a", "wifi_home", now=1000)
        with self.assertRaises(ValueError):
            s.snooze("a", "pc_online", now=1001)

if __name__ == "__main__":
    unittest.main()
