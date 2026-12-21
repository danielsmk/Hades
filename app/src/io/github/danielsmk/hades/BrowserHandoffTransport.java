package io.github.danielsmk.hades;

import java.io.BufferedReader;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.URI;
import java.net.URL;
import java.net.URLConnection;
import java.nio.charset.StandardCharsets;
import javax.net.ssl.HttpsURLConnection;

/** HTTPS-only transport for the one-shot Browser screen handoff to the paired Hades endpoint. */
final class BrowserHandoffTransport {
    interface TokenSource { String read() throws Exception; }
    interface Connector { Connection open(URL url) throws Exception; }
    interface BodyWriter { void write() throws Exception; }
    interface WriteGate { boolean write(String exactPayload, BodyWriter writer) throws Exception; }
    interface Cancellation { boolean isCancelled(); }
    interface ConnectionListener { void opened(Connection connection); }

    interface Connection {
        void setInstanceFollowRedirects(boolean follow);
        void setConnectTimeout(int timeoutMs);
        void setReadTimeout(int timeoutMs);
        void setRequestMethod(String method) throws Exception;
        void setRequestProperty(String name, String value);
        void setDoOutput(boolean doOutput);
        void setFixedLengthStreamingMode(int length);
        OutputStream getOutputStream() throws Exception;
        int getResponseCode() throws Exception;
        InputStream getInputStream() throws Exception;
        InputStream getErrorStream();
        void disconnect();
    }

    private static final Connector HTTPS_CONNECTOR = url -> {
        URLConnection raw = url.openConnection();
        if (!(raw instanceof HttpsURLConnection)) {
            throw new IOException("HTTPS connection required");
        }
        return new HttpsConnection((HttpsURLConnection) raw);
    };

    static Connector httpsConnector() { return HTTPS_CONNECTOR; }

    private BrowserHandoffTransport() {}

    /** True only for a syntactically valid HTTPS base with normal platform TLS verification. */
    static boolean isSecureBaseUrl(String rawBaseUrl) {
        return screenEndpoint(rawBaseUrl) != null;
    }

    /** Validate the URL before a token is read or a connector/socket is opened. */
    private static URL screenEndpoint(String rawBaseUrl) {
        if (rawBaseUrl == null) return null;
        String base = rawBaseUrl.trim();
        if (base.isEmpty()) return null;
        try {
            URI uri = new URI(base);
            String scheme = uri.getScheme();
            String host = uri.getHost();
            int port = uri.getPort();
            if (scheme == null || !"https".equalsIgnoreCase(scheme) || host == null || host.isEmpty()
                    || uri.getUserInfo() != null || uri.getRawQuery() != null || uri.getRawFragment() != null
                    || port == 0 || port < -1 || port > 65535) return null;
            String path = uri.getRawPath();
            if (path != null && (path.contains("/../") || path.endsWith("/..")
                    || path.contains("/./") || path.endsWith("/."))) return null;
            String endpoint = base.replaceAll("/+$", "") + "/device/screen";
            return new URL(endpoint);
        } catch (Exception invalid) {
            return null;
        }
    }

    /**
     * Send one JSON capture. The platform HttpsURLConnection keeps its default trust manager and
     * hostname verifier; no custom TLS trust or redirect following is installed.
     */
    static String post(String baseUrl, TokenSource tokenSource, String payload,
                       Connector connector, WriteGate gate, Cancellation cancellation,
                       ConnectionListener listener) {
        URL endpoint = screenEndpoint(baseUrl);
        if (endpoint == null) {
            return "eroare: endpoint HTTPS Hades valid necesar; captura nu a fost trimisă";
        }
        if (payload == null || payload.isEmpty() || tokenSource == null || connector == null
                || gate == null || cancellation == null) {
            return "eroare: cerere Hades invalidă";
        }
        if (cancellation.isCancelled()) return "eroare: anulată";

        final String token;
        try {
            token = tokenSource.read();
        } catch (Exception failure) {
            return "eroare: pairing indisponibil";
        }
        if (token == null || token.isEmpty()) return "eroare: fă pairing întâi";

        Connection connection = null;
        try {
            connection = connector.open(endpoint);
            if (listener != null) listener.opened(connection);
            if (cancellation.isCancelled()) return "eroare: anulată";
            connection.setInstanceFollowRedirects(false);
            connection.setConnectTimeout(5000);
            connection.setReadTimeout(10000);
            connection.setRequestMethod("POST");
            connection.setRequestProperty("Accept", "application/json");
            connection.setRequestProperty("Content-Type", "application/json; charset=utf-8");
            connection.setRequestProperty("X-Hades-Token", token);
            connection.setDoOutput(true);
            byte[] bytes = payload.getBytes(StandardCharsets.UTF_8);
            connection.setFixedLengthStreamingMode(bytes.length);
            final Connection bodyConnection = connection;
            boolean wrote = gate.write(payload, () -> {
                if (cancellation.isCancelled()) throw new IOException("POST cancelled before output");
                try (OutputStream out = bodyConnection.getOutputStream()) {
                    if (cancellation.isCancelled()) throw new IOException("POST cancelled before body");
                    out.write(bytes);
                    out.flush();
                }
            });
            if (!wrote) return cancellation.isCancelled() ? "eroare: anulată" : "eroare: POST respins";
            if (cancellation.isCancelled()) return "eroare: anulată";
            int code = connection.getResponseCode();
            if (code >= 300 && code < 400) return "eroare: redirect Hades respins";
            InputStream input = code >= 400 ? connection.getErrorStream() : connection.getInputStream();
            StringBuilder body = new StringBuilder();
            if (input != null) {
                try (BufferedReader reader = new BufferedReader(
                        new InputStreamReader(input, StandardCharsets.UTF_8))) {
                    char[] buffer = new char[2048];
                    int count;
                    while ((count = reader.read(buffer)) >= 0 && body.length() < 16384) {
                        body.append(buffer, 0, Math.min(count, 16384 - body.length()));
                    }
                }
            }
            return code + " " + body;
        } catch (Exception failure) {
            return cancellation.isCancelled()
                    ? "eroare: anulată"
                    : "eroare: endpoint HTTPS Hades indisponibil sau certificat invalid";
        } finally {
            if (connection != null) connection.disconnect();
        }
    }

    private static final class HttpsConnection implements Connection {
        private final HttpsURLConnection connection;
        HttpsConnection(HttpsURLConnection value) { connection = value; }
        @Override public void setInstanceFollowRedirects(boolean follow) {
            connection.setInstanceFollowRedirects(follow);
        }
        @Override public void setConnectTimeout(int timeoutMs) { connection.setConnectTimeout(timeoutMs); }
        @Override public void setReadTimeout(int timeoutMs) { connection.setReadTimeout(timeoutMs); }
        @Override public void setRequestMethod(String method) throws Exception { connection.setRequestMethod(method); }
        @Override public void setRequestProperty(String name, String value) {
            connection.setRequestProperty(name, value);
        }
        @Override public void setDoOutput(boolean doOutput) { connection.setDoOutput(doOutput); }
        @Override public void setFixedLengthStreamingMode(int length) {
            connection.setFixedLengthStreamingMode(length);
        }
        @Override public OutputStream getOutputStream() throws Exception { return connection.getOutputStream(); }
        @Override public int getResponseCode() throws Exception { return connection.getResponseCode(); }
        @Override public InputStream getInputStream() throws Exception { return connection.getInputStream(); }
        @Override public InputStream getErrorStream() { return connection.getErrorStream(); }
        @Override public void disconnect() { connection.disconnect(); }
    }
}
