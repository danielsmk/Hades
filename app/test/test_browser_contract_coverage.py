from __future__ import annotations

import json
import unittest
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
MATRIX_PATH = ROOT / "test" / "browser_contract_cases.json"
SPEC_PATH = ROOT / "BROWSER_CONTRACT.md"
EXPECTED_FINDINGS = {
    "service_worker_all_requests",
    "exact_user_consent_boundary",
    "process_wide_cookie_setting_lifecycle_isolation",
    "native_activity_click_consent",
}
EXPECTED_REQUIRED_IDS = {
    "service_worker": {f"SW-{number:02d}" for number in range(1, 10)},
    "consent": {f"CONS-{number:02d}" for number in range(1, 17)},
    "cookie_lease": {f"COOKIE-{number:02d}" for number in range(1, 8)},
}
REQUIRED_FIELDS = {"id", "group", "polarity", "scenario", "stimulus", "expected", "oracle", "spec_ref"}


def load_matrix() -> dict:
    return json.loads(MATRIX_PATH.read_text(encoding="utf-8"))


class BrowserContractCoverageTests(unittest.TestCase):
    def setUp(self) -> None:
        self.matrix = load_matrix()
        self.cases = self.matrix["cases"]

    def test_matrix_is_explicitly_pre_implementation_not_runtime_evidence(self) -> None:
        self.assertEqual(self.matrix["execution_class"], "pre_implementation_structural_contract_only")
        self.assertIs(self.matrix["runtime_implementation_tested"], False)
        self.assertIn("PRE-IMPLEMENTARE", SPEC_PATH.read_text(encoding="utf-8"))
        self.assertIn("nu execută WebView", SPEC_PATH.read_text(encoding="utf-8"))

    def test_each_hades_review_finding_has_positive_and_negative_cases(self) -> None:
        self.assertEqual(set(self.matrix["review_findings"]), EXPECTED_FINDINGS)
        polarities: dict[str, set[str]] = defaultdict(set)
        for case in self.cases:
            polarities[case["group"]].add(case["polarity"])
        self.assertEqual(set(polarities), set(EXPECTED_REQUIRED_IDS))
        for group in EXPECTED_REQUIRED_IDS:
            with self.subTest(group=group):
                self.assertEqual(polarities[group], {"positive", "negative"})

    def test_required_case_ids_are_complete_unique_and_grouped(self) -> None:
        self.assertEqual(
            {group: set(ids) for group, ids in self.matrix["required_case_ids"].items()},
            EXPECTED_REQUIRED_IDS,
        )
        ids = [case.get("id") for case in self.cases]
        self.assertEqual(len(ids), len(set(ids)), "case IDs must be unique")
        case_by_id = {case["id"]: case for case in self.cases}
        self.assertEqual(set(case_by_id), set().union(*EXPECTED_REQUIRED_IDS.values()))
        for group, required_ids in EXPECTED_REQUIRED_IDS.items():
            for case_id in required_ids:
                with self.subTest(case_id=case_id):
                    self.assertEqual(case_by_id[case_id]["group"], group)

    def test_every_case_has_reproducible_stimulus_expected_result_and_oracle(self) -> None:
        for case in self.cases:
            with self.subTest(case_id=case.get("id")):
                self.assertTrue(REQUIRED_FIELDS.issubset(case))
                for field in REQUIRED_FIELDS:
                    self.assertIsInstance(case[field], str)
                    self.assertTrue(case[field].strip(), f"{case['id']} has empty {field}")
                self.assertIn(case["polarity"], {"positive", "negative"})
                self.assertTrue(case["spec_ref"].startswith("BROWSER_CONTRACT.md#"))
                self.assertIn("BROWSER_CONTRACT.md", case["spec_ref"])

    def test_required_edges_are_explicitly_present(self) -> None:
        case_by_id = {case["id"]: case for case in self.cases}
        required_expected = {
            "SW-01": ("positive", "before first WebView"),
            "SW-04": ("negative", "blocked response"),
            "SW-05": ("negative", "no WebView fallback"),
            "SW-06": ("positive", "manually"),
            "SW-07": ("negative", "reject the target"),
            "SW-08": ("negative", "at the bound"),
            "CONS-01": ("positive", "one POST"),
            "CONS-03": ("negative", "No consent token"),
            "CONS-04": ("negative", "background"),
            "CONS-05": ("positive", "retained native Button identity"),
            "CONS-06": ("negative", "Reject the virtual descendant"),
            "CONS-08": ("negative", "Suppress POST"),
            "CONS-09": ("negative", "Do not capture"),
            "CONS-10": ("positive", "before serialization"),
            "COOKIE-01": ("positive", "setting stays unchanged"),
            "COOKIE-03": ("positive", "close"),
            "COOKIE-04": ("positive", "destroy cleanup"),
            "COOKIE-05": ("positive", "last owner releases"),
            "COOKIE-06": ("positive", "processes are distinct"),
            "COOKIE-07": ("negative", "before changing"),
            "CONS-11": ("negative", "Invalidate the existing token immediately"),
            "CONS-12": ("positive", "outside the WebView subtree"),
            "CONS-13": ("positive", "ACTION_CLICK"),
            "CONS-14": ("positive", "captured origin"),
            "CONS-15": ("negative", "revokes the token immediately"),
            "CONS-16": ("negative", "never reports success"),
        }
        for case_id, (polarity, phrase) in required_expected.items():
            with self.subTest(case_id=case_id):
                case = case_by_id[case_id]
                self.assertEqual(case["polarity"], polarity)
                self.assertIn(phrase.casefold(), case["expected"].casefold())

    def test_consent_uses_native_click_listener_and_real_view_ancestry(self) -> None:
        cases = {case["id"]: case for case in self.cases}
        real = cases["CONS-05"]
        self.assertIn("clickedView == consentButton", real["native_click_oracle"])
        self.assertIn("ViewParent", real["native_click_oracle"])
        self.assertIn("outside", real["stimulus"])
        self.assertIn("WebView", real["stimulus"])
        self.assertIn("fail closed", real["native_click_oracle"])
        self.assertIn("AccessibilityNodeInfo-to-View mapping is not used", real["native_click_oracle"])

        accessibility_click = cases["CONS-13"]
        self.assertIn("ACTION_CLICK", accessibility_click["stimulus"])
        self.assertIn("performClick", accessibility_click["stimulus"])
        self.assertIn("clickedView == consentButton", accessibility_click["expected"])
        self.assertIn("ViewParent", accessibility_click["oracle"])
        self.assertIn("native_click_count=1", accessibility_click["oracle"])
        self.assertIn("capture=1", accessibility_click["oracle"])
        self.assertIn("POST=1 maximum", accessibility_click["oracle"])

        spoof = cases["CONS-06"]
        self.assertIn("virtual descendant", spoof["scenario"])
        self.assertIn("WebView", spoof["native_click_oracle"])
        self.assertEqual(
            set(spoof["webview_mimicked_properties"]),
            {
                "packageName equal to the host application package",
                "windowId equal to the BrowserActivity window",
                "viewIdResourceName equal to the native button if the provider surfaces that property",
                "className or role equal to the native button",
                "text and contentDescription equal to the button label",
                "bounds equal to the native button bounds where provider geometry permits",
                "clickable and focusable flags equal to the button",
                "supported accessibility actions matching the button",
            },
        )
        self.assertIn("native_click_count=0", spoof["oracle"])
        self.assertIn("token=0", spoof["oracle"])
        self.assertIn("capture=0", spoof["oracle"])
        self.assertIn("POST=0", spoof["oracle"])

        no_feedback = cases["CONS-16"]
        self.assertEqual(no_feedback["polarity"], "negative")
        self.assertIn("zero success feedback", no_feedback["oracle"])
        self.assertIn("zero page/DOM/virtual-node success events", no_feedback["oracle"])

    def test_contract_does_not_claim_public_accessibility_source_view_mapping(self) -> None:
        spec = SPEC_PATH.read_text(encoding="utf-8")
        self.assertIn("Android nu expune prin API-ul public o referință la `View`-ul sursă", spec)
        self.assertIn("Dovada provine din listenerul direct", spec)
        self.assertNotIn("candidate Accessibility source is matched", spec)
        self.assertIn("`ACTION_CLICK` de accesibilitate asupra **acelui control nativ**", spec)
        self.assertIn("Callback-ul generic al unui serviciu Accessibility", spec)

    def test_consent_matrix_references_have_section_anchors(self) -> None:
        spec = SPEC_PATH.read_text(encoding="utf-8")
        old_anchor = "2-consimțământ-exact-și-identitate-nativă-pentru-handoff"
        current_heading = "## 2. Consimțământ exact prin controlul nativ și handoff"
        self.assertIn(f'<a id="{old_anchor}"></a>', spec)
        self.assertIn(current_heading, spec)
        valid_anchors = {old_anchor, "2-consimțământ-exact-prin-controlul-nativ-și-handoff"}
        for case in self.cases:
            if case["group"] == "consent":
                with self.subTest(case_id=case["id"]):
                    anchor = case["spec_ref"].split("#", 1)[1]
                    self.assertIn(anchor, valid_anchors)

    def test_consent_native_ux_and_revocation_require_fresh_tap(self) -> None:
        cases = {case["id"]: case for case in self.cases}
        control_text = "Capturează pagina o dată"
        for case_id in ("CONS-01", "CONS-12"):
            with self.subTest(case_id=case_id):
                combined = " ".join(cases[case_id][field] for field in ("scenario", "stimulus", "expected", "oracle"))
                self.assertIn(control_text, combined)
                self.assertIn("current URL" if case_id == "CONS-01" else "current/target URL", combined)
                self.assertIn("outside WebView", combined)
        revoked = cases["CONS-11"]
        for term in ("navigation", "background", "window"):
            self.assertIn(term, revoked["stimulus"].casefold())
        self.assertIn("fresh explicit native tap", revoked["oracle"])
        self.assertIn("capture=0", revoked["oracle"])
        self.assertIn("POST=0", revoked["oracle"])

        capture_state = cases["CONS-14"]
        self.assertIn("Captură în curs", capture_state["expected"])
        self.assertIn("https://docs.example.test", capture_state["expected"])
        revoked_in_progress = cases["CONS-15"]
        self.assertIn("foreground loss", revoked_in_progress["scenario"])
        self.assertIn("new native activation", revoked_in_progress["expected"])
        self.assertIn("no automatic retry", revoked_in_progress["oracle"])

    def test_api_26_and_27_are_each_exercised_by_sw09(self) -> None:
        case = next(case for case in self.cases if case["id"] == "SW-09")
        self.assertEqual(case["polarity"], "negative")
        for field in ("scenario", "stimulus", "expected", "oracle"):
            with self.subTest(field=field):
                self.assertIn("26", case[field])
                self.assertIn("27", case[field])
        self.assertIn("each has WebView construction count zero", case["oracle"])

    def test_contract_has_no_duplicate_case_titles(self) -> None:
        scenarios = [case["scenario"] for case in self.cases]
        counts = Counter(scenarios)
        self.assertFalse([scenario for scenario, count in counts.items() if count > 1])


if __name__ == "__main__":
    unittest.main()
