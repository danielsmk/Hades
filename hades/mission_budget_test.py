import time, unittest
from mission_budget import Budget, MissionBudget

def make():
    m = MissionBudget(Budget(max_seconds=100, max_tool_calls=10, max_credits=10))
    m.started_at = time.time()
    return m

class TestBudget(unittest.TestCase):
    def test_ok_under_warn(self):
        self.assertEqual(make().spend(tool_calls=5)["state"], "OK")
    def test_warn_at_80(self):
        self.assertEqual(make().spend(tool_calls=8)["state"], "AVERTIZEAZA")
    def test_park_at_100_with_partial(self):
        s = make().spend(credits=10, partial_result="3 proiecte gasite")
        self.assertEqual(s["state"], "PARCHEAZA")
        self.assertEqual(s["partial_result"], "3 proiecte gasite")
    def test_time_dimension(self):
        m = make()
        self.assertEqual(m.status(now=m.started_at + 90)["state"], "AVERTIZEAZA")
        self.assertEqual(m.status(now=m.started_at + 101)["state"], "PARCHEAZA")
    def test_resume_state_kept(self):
        s = make().spend(tool_calls=3, credits=2.5)
        self.assertEqual(s["resume"], {"tool_calls": 3, "credits": 2.5})

if __name__ == "__main__":
    unittest.main()
