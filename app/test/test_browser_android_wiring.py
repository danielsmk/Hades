import unittest
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
ANDROID = "{http://schemas.android.com/apk/res/android}"


class BrowserAndroidWiringTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.manifest = ET.parse(ROOT / "AndroidManifest.xml").getroot()
        cls.application = cls.manifest.find("application")
        cls.browser_activity = next(
            node for node in cls.application.findall("activity")
            if node.get(ANDROID + "name") == ".BrowserActivity"
        )
        cls.capture_service = next(
            node for node in cls.application.findall("service")
            if node.get(ANDROID + "name") == ".BrowserCaptureService"
        )
        cls.application_java = (ROOT / "src/io/github/danielsmk/hades/HadesApplication.java").read_text()
        cls.activity_java = (ROOT / "src/io/github/danielsmk/hades/BrowserActivity.java").read_text()
        cls.broker_java = (ROOT / "src/io/github/danielsmk/hades/BrowserCaptureService.java").read_text()
        cls.guard_java = (ROOT / "src/io/github/danielsmk/hades/BrowserHandoffBrokerGuard.java").read_text()
        cls.boundary_java = (ROOT / "src/io/github/danielsmk/hades/BrowserHandoffWriteBoundary.java").read_text()
        cls.transport_java = (ROOT / "src/io/github/danielsmk/hades/BrowserHandoffTransport.java").read_text()
        cls.handoff_java = (ROOT / "src/io/github/danielsmk/hades/BrowserHandoffPolicy.java").read_text()
        cls.main_java = (ROOT / "src/io/github/danielsmk/hades/MainActivity.java").read_text()
        cls.ids_xml = (ROOT / "res/values/ids.xml").read_text()

    def test_isolated_browser_activity_and_internal_broker(self):
        self.assertEqual(":browser", self.browser_activity.get(ANDROID + "process"))
        self.assertEqual("false", self.browser_activity.get(ANDROID + "exported"))
        self.assertEqual("false", self.capture_service.get(ANDROID + "exported"))
        self.assertIsNone(self.capture_service.get(ANDROID + "process"))
        self.assertIn(".HadesApplication", self.application.get(ANDROID + "name"))

    def test_profile_and_worker_bootstrap_order(self):
        self.assertLess(self.application_java.index("WebView.setDataDirectorySuffix"),
                        self.application_java.index("ServiceWorkerController.getInstance()"))
        self.assertLess(self.application_java.index("ServiceWorkerController.getInstance()"),
                        self.application_java.index("BrowserRuntime.markReady"))
        self.assertIn("Build.VERSION.SDK_INT < 28", self.application_java)
        self.assertIn("BrowserRuntime.failClosedWorkerClient()", self.application_java)

    def test_native_consent_identity_and_address_redaction_id(self):
        self.assertIn('button("Capturează pagina o dată", true)', self.activity_java)
        self.assertIn("clickedView -> onNativeConsentListener(clickedView, retainedButton)", self.activity_java)
        self.assertIn("clickedView != retainedButton || retainedButton != consentButton", self.activity_java)
        self.assertIn("BrowserViewAncestry.reachesOutsideWebView", self.activity_java)
        self.assertIn("R.id.browser_address", self.activity_java)
        self.assertIn('name="browser_address"', self.ids_xml)
        self.assertNotIn("addJavascriptInterface", self.activity_java)
        self.assertIn("settings.setJavaScriptEnabled(false)", self.activity_java)

    def test_capture_broker_is_bound_messenger_only(self):
        self.assertIn("new Messenger(new IncomingHandler(this))", self.broker_java)
        self.assertIn("bindService(intent, brokerConnection, Context.BIND_AUTO_CREATE)", self.activity_java)
        self.assertNotIn("startService(", self.activity_java)
        self.assertNotIn("onStartCommand(", self.broker_java)
        self.assertIn("data.setClassLoader(BrowserCaptureService.class.getClassLoader())", self.broker_java)
        self.assertNotIn("ResultReceiver.class.getClassLoader()", self.broker_java)
        self.assertIn("requestGuard.recordCapture", self.broker_java)
        self.assertIn("requestGuard.beginPost", self.broker_java)

    def test_launcher_exposes_browser_without_removing_proot(self):
        self.assertIn("BrowserActivity.class", self.main_java)
        self.assertIn("PRootShellActivity.class", self.main_java)

    def test_handoff_requires_https_and_disables_redirects(self):
        self.assertIn("BrowserHandoffTransport.post(", self.broker_java)
        self.assertIn("BrowserHandoffTransport.isSecureBaseUrl(Status.baseUrl(this))", self.broker_java)
        self.assertNotIn("HttpURLConnection", self.broker_java)
        self.assertIn("connection.setInstanceFollowRedirects(false)", self.transport_java)
        self.assertIn("if (code >= 300 && code < 400)", self.transport_java)
        self.assertLess(self.transport_java.index("URL endpoint = screenEndpoint(baseUrl)"),
                        self.transport_java.index("token = tokenSource.read()"))
        self.assertLess(self.transport_java.index("URL endpoint = screenEndpoint(baseUrl)"),
                        self.transport_java.index("connection = connector.open(endpoint)"))
        self.assertNotIn("setSSLSocketFactory", self.transport_java)
        self.assertNotIn("setHostnameVerifier", self.transport_java)
        self.assertIn("secure_handoff_endpoint", self.broker_java)
        self.assertIn("endpointul implicit HTTP nu este acceptat", self.activity_java)
        self.assertIn("secureHandoffEndpoint && broker != null", self.activity_java)

    def test_cancel_invalidates_write_gate_before_job_disconnect(self):
        start = self.broker_java.index("private void cancelRequest(String requestId)")
        end = self.broker_java.index("private void sendFailure", start)
        cancel_body = self.broker_java[start:end]
        self.assertLess(cancel_body.index("requestGuard.cancel(requestId)"),
                        cancel_body.index("job.cancel()"))
        self.assertNotIn("poster.execute", cancel_body)
        self.assertIn("requestGuard.writePost(job.requestId, job.windowId", self.broker_java)
        self.assertIn("permit.boundary.commit(writer::write)", self.guard_java)
        self.assertIn("compareAndSet(State.READY, State.CANCELLED)", self.boundary_java)
        self.assertIn("compareAndSet(State.READY, State.COMMITTED)", self.boundary_java)


if __name__ == "__main__":
    unittest.main()
