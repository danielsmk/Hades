package io.github.danielsmk.hades;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.URL;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import javax.net.ssl.SSLHandshakeException;
import javax.net.ssl.SSLPeerUnverifiedException;

/** Deterministic tests for the production HTTPS transport seam used by BrowserCaptureService. */
public final class BrowserHandoffTransportChecks {
    private static int checks;

    private static final class FakeConnection implements BrowserHandoffTransport.Connection {
        boolean followsRedirects = true;
        boolean doOutput;
        boolean disconnected;
        int outputCalls;
        String method;
        int fixedLength = -1;
        int responseCode = 200;
        final Map<String, String> headers = new HashMap<>();
        final ByteArrayOutputStream body = new ByteArrayOutputStream();

        @Override public void setInstanceFollowRedirects(boolean follow) { followsRedirects = follow; }
        @Override public void setConnectTimeout(int timeoutMs) { }
        @Override public void setReadTimeout(int timeoutMs) { }
        @Override public void setRequestMethod(String value) { method = value; }
        @Override public void setRequestProperty(String name, String value) { headers.put(name, value); }
        @Override public void setDoOutput(boolean value) { doOutput = value; }
        @Override public void setFixedLengthStreamingMode(int value) { fixedLength = value; }
        @Override public OutputStream getOutputStream() { outputCalls++; return body; }
        @Override public int getResponseCode() { return responseCode; }
        @Override public InputStream getInputStream() { return new ByteArrayInputStream("ok".getBytes()); }
        @Override public InputStream getErrorStream() { return new ByteArrayInputStream(new byte[0]); }
        @Override public void disconnect() { disconnected = true; }
    }

    public static void main(String[] args) {
        httpAndMalformedUrlsFailBeforeSecretsOrSockets();
        httpsPostUsesExactHostAndDisablesRedirects();
        redirectIsRejectedWithoutFollowup();
        cancellationWinsRealTransportBoundary();
        tlsAndHostnameFailuresFailClosed();
        System.out.println("BrowserHandoffTransportChecks: " + checks + " checks passed");
    }

    private static void httpAndMalformedUrlsFailBeforeSecretsOrSockets() {
        final int[] tokenReads = {0};
        final int[] connectorCalls = {0};
        final int[] writes = {0};
        BrowserHandoffTransport.TokenSource token = () -> { tokenReads[0]++; return "pair-token"; };
        BrowserHandoffTransport.Connector connector = url -> { connectorCalls[0]++; return new FakeConnection(); };
        BrowserHandoffTransport.WriteGate gate = (payload, writer) -> { writes[0]++; writer.write(); return true; };

        String result = BrowserHandoffTransport.post("http://10.0.0.5:8890", token, "{}", connector,
                gate, () -> false, null);
        check(result.contains("HTTPS"), "HTTP endpoint fails with clear HTTPS requirement");
        check(tokenReads[0] == 0 && connectorCalls[0] == 0 && writes[0] == 0,
                "HTTP endpoint reads no token and opens no connector or body writer");

        for (String malformed : new String[]{"https://", "https://user:pass@example.com", "https://example.com/x/../y", "not a url"}) {
            result = BrowserHandoffTransport.post(malformed, token, "{}", connector, gate, () -> false, null);
            check(result.contains("HTTPS"), "malformed HTTPS URL fails closed: " + malformed);
        }
        check(tokenReads[0] == 0 && connectorCalls[0] == 0 && writes[0] == 0,
                "malformed endpoints cause zero token, connector, or body use");
    }

    private static void httpsPostUsesExactHostAndDisablesRedirects() {
        final int[] tokenReads = {0};
        final int[] connectorCalls = {0};
        final URL[] opened = {null};
        FakeConnection connection = new FakeConnection();
        BrowserHandoffTransport.Connector connector = url -> {
            connectorCalls[0]++;
            opened[0] = url;
            return connection;
        };
        String result = BrowserHandoffTransport.post("https://hades.example:8443/base/", () -> {
            tokenReads[0]++;
            return "pair-token";
        }, "{\"window_id\":5}", connector,
                (payload, writer) -> { writer.write(); return true; }, () -> false, null);
        check(result.startsWith("200"), "HTTPS response is returned");
        check(tokenReads[0] == 1 && connectorCalls[0] == 1, "one token read and one connection");
        check("hades.example".equals(opened[0].getHost()) && opened[0].getPort() == 8443,
                "configured HTTPS host and port are retained");
        check("/base/device/screen".equals(opened[0].getPath()), "screen endpoint is appended once");
        check(!connection.followsRedirects && "POST".equals(connection.method), "POST disables redirects");
        check("pair-token".equals(connection.headers.get("X-Hades-Token")), "pairing token uses HTTPS request header");
        check("{\"window_id\":5}".equals(connection.body.toString()), "exact JSON payload is written");
        check(connection.fixedLength == connection.body.size() && connection.disconnected,
                "fixed-length body is closed and connection is disconnected");
    }

    private static void redirectIsRejectedWithoutFollowup() {
        FakeConnection connection = new FakeConnection();
        connection.responseCode = 302;
        final int[] opens = {0};
        String result = BrowserHandoffTransport.post("https://hades.example", () -> "token", "{}",
                url -> { opens[0]++; return connection; },
                (payload, writer) -> { writer.write(); return true; }, () -> false, null);
        check(result.contains("redirect") && opens[0] == 1, "redirect response is rejected with no followup connection");
        check(!connection.followsRedirects, "redirect following remains disabled");
    }

    private static void cancellationWinsRealTransportBoundary() {
        BrowserHandoffBrokerGuard guard = new BrowserHandoffBrokerGuard();
        String id = "transport-barrier";
        String payload = "{\"window_id\":21}";
        check(guard.recordCapture(id, 21, payload), "transport boundary capture setup");
        check(guard.beginPost(id, 21, payload), "transport boundary post setup");
        CountDownLatch beforeBoundary = new CountDownLatch(1);
        CountDownLatch releaseBoundary = new CountDownLatch(1);
        FakeConnection connection = new FakeConnection();
        AtomicReference<String> result = new AtomicReference<>();
        AtomicReference<Throwable> failure = new AtomicReference<>();
        Thread poster = new Thread(() -> {
            try {
                result.set(BrowserHandoffTransport.post("https://hades.example", () -> "token", payload,
                        url -> connection,
                        (exactPayload, writer) -> {
                            beforeBoundary.countDown();
                            if (!releaseBoundary.await(2, TimeUnit.SECONDS)) throw new IOException("barrier timeout");
                            return guard.writePost(id, 21, exactPayload, writer::write);
                        },
                        () -> guard.isCancelled(id), null));
            } catch (Throwable caught) {
                failure.set(caught);
            }
        }, "browser-transport-cancel-race");
        poster.start();
        try {
            check(beforeBoundary.await(2, TimeUnit.SECONDS), "production transport reached pre-output gate barrier");
            check(guard.cancel(id), "cancel atomically wins immediately before transport output commit");
            releaseBoundary.countDown();
            poster.join(2000);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new AssertionError("transport barrier interrupted", interrupted);
        } finally {
            releaseBoundary.countDown();
        }
        check(!poster.isAlive(), "transport thread exits after barrier release");
        check(failure.get() == null, "transport handles gate cancellation as a result");
        check(result.get() != null && result.get().contains("anulată"), "transport reports cancelled request");
        check(connection.outputCalls == 0 && connection.body.size() == 0,
                "winning cancellation never opens output or sends body bytes");
        check(connection.disconnected, "cancelled connection is closed");
    }

    private static void tlsAndHostnameFailuresFailClosed() {
        for (Exception tlsFailure : new Exception[]{
                new SSLHandshakeException("untrusted certificate"),
                new SSLPeerUnverifiedException("hostname mismatch")}) {
            final int[] writes = {0};
            String result = BrowserHandoffTransport.post("https://hades.example", () -> "token", "{}",
                    url -> { throw tlsFailure; },
                    (payload, writer) -> { writes[0]++; writer.write(); return true; }, () -> false, null);
            check(result.contains("certificat invalid"), "TLS or hostname failure returns explicit HTTPS error");
            check(writes[0] == 0, "TLS or hostname failure sends no body");
        }
    }

    private static void check(boolean condition, String message) {
        checks++;
        if (!condition) throw new AssertionError(message);
    }
}
