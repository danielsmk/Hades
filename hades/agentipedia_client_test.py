import json
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from agentipedia_client import (AgentipediaClient, Refused,
                                approval_digest, is_tailnet_endpoint)

TAILNET = "http://100.64.0.1:3131"


def ok_transport(calls):
    def transport(url, headers, timeout):
        calls.append((url, headers))
        return json.dumps({"items": [{"fact": "x", "citation": "vault/a.md"}]}).encode()
    return transport


class TestTailnet(unittest.TestCase):
    def test_accepts_tailnet_ip_and_ts_net(self):
        self.assertTrue(is_tailnet_endpoint(TAILNET))
        self.assertTrue(is_tailnet_endpoint("https://pc.tail1234.ts.net:3131"))

    def test_refuses_public_and_loopback_by_default(self):
        self.assertFalse(is_tailnet_endpoint("http://8.8.8.8:3131"))
        self.assertFalse(is_tailnet_endpoint("http://127.0.0.1:3131"))
        self.assertFalse(is_tailnet_endpoint("http://example.com"))


class TestGate(unittest.TestCase):
    def test_public_endpoint_refused_before_any_request(self):
        calls = []
        c = AgentipediaClient("http://8.8.8.8:3131", lambda d, s: True,
                              transport=ok_transport(calls))
        with self.assertRaises(Refused):
            c.recall("ceva")
        self.assertEqual(calls, [])

    def test_denied_approval_means_no_request(self):
        calls = []
        c = AgentipediaClient(TAILNET, lambda d, s: False,
                              transport=ok_transport(calls))
        with self.assertRaises(Refused):
            c.recall("ceva")
        self.assertEqual(calls, [])

    def test_approver_exception_is_refusal(self):
        def boom(d, s):
            raise TimeoutError("poarta n-a raspuns")
        c = AgentipediaClient(TAILNET, boom, transport=ok_transport([]))
        with self.assertRaises(Refused):
            c.recall("ceva")

    def test_approval_once_per_session_with_digest(self):
        seen = []
        c = AgentipediaClient(TAILNET,
                              lambda d, s: seen.append(d) or True,
                              transport=ok_transport([]))
        c.recall("a")
        c.search("b")
        self.assertEqual(seen, [approval_digest(TAILNET)])


class TestRead(unittest.TestCase):
    def test_result_has_provenance(self):
        c = AgentipediaClient(TAILNET, lambda d, s: True,
                              transport=ok_transport([]))
        r = c.recall("memorie")
        self.assertEqual(r.items[0]["citation"], "vault/a.md")
        self.assertEqual(r.provenance["source"], "Agentipedia via Agentiverse")
        self.assertEqual(r.provenance["approval_digest"], approval_digest(TAILNET))
        self.assertIn("fetched_at", r.provenance)

    def test_timeout_is_refusal_not_partial(self):
        def slow(url, headers, timeout):
            raise TimeoutError("prea incet")
        c = AgentipediaClient(TAILNET, lambda d, s: True, transport=slow)
        with self.assertRaises(Refused):
            c.recall("ceva")

    def test_token_sent_as_header_never_in_provenance(self):
        calls = []
        c = AgentipediaClient(TAILNET, lambda d, s: True, token="SECRET-TEST",
                              transport=ok_transport(calls))
        r = c.recall("ceva")
        self.assertEqual(calls[0][1]["Authorization"], "Bearer SECRET-TEST")
        self.assertNotIn("SECRET-TEST", json.dumps(r.provenance))

    def test_write_refused_in_code(self):
        c = AgentipediaClient(TAILNET, lambda d, s: True,
                              transport=ok_transport([]))
        for fn in (c.write, c.put, c.delete):
            with self.assertRaises(Refused):
                fn("x")


class TestMockServer(unittest.TestCase):
    def test_against_real_local_http_server(self):
        class H(BaseHTTPRequestHandler):
            def do_GET(self):
                body = json.dumps({"items": [{"fact": "din mock"}]}).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *a):
                pass

        srv = ThreadingHTTPServer(("127.0.0.1", 0), H)
        threading.Thread(target=srv.serve_forever, daemon=True).start()
        try:
            endpoint = f"http://127.0.0.1:{srv.server_address[1]}"
            c = AgentipediaClient(endpoint, lambda d, s: True,
                                  allow_loopback=True)  # doar dev/test
            self.assertEqual(c.recall("q").items, [{"fact": "din mock"}])
        finally:
            srv.shutdown()
            srv.server_close()


if __name__ == "__main__":
    unittest.main()
