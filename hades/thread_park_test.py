import json, unittest
from thread_park import Thread, ThreadPark

class TestPark(unittest.TestCase):
    def test_one_active_only(self):
        p = ThreadPark()
        p.activate(Thread("a", "Fir A"))
        displaced = p.activate(Thread("b", "Fir B"))
        self.assertEqual(p.active.id, "b")
        self.assertEqual(displaced.id, "a")
        self.assertIn("a", p.parked)

    def test_resume_restores_exact_state(self):
        p = ThreadPark()
        state = {"last_msg": "aproba patch-ul", "pending": ["update_publish"]}
        p.activate(Thread("a", "Fir A", state=state))
        p.activate(Thread("b", "Fir B"))
        resumed = p.resume("a")
        self.assertEqual(resumed.state, state)
        self.assertEqual(p.active.id, "a")
        self.assertIn("b", p.parked)

    def test_summary_defaults_to_title(self):
        p = ThreadPark()
        p.park(Thread("x", "Titlu lung de fir"))
        self.assertEqual(p.list_parked()[0]["summary"], "Titlu lung de fir")

    def test_unknown_resume_raises(self):
        with self.assertRaises(KeyError):
            ThreadPark().resume("nope")

    def test_json_roundtrip_shape(self):
        p = ThreadPark(); p.activate(Thread("a", "A")); p.activate(Thread("b", "B"))
        data = json.loads(p.to_json())
        self.assertEqual(data["active"]["id"], "b")
        self.assertEqual(len(data["parked"]), 1)

if __name__ == "__main__":
    unittest.main()
