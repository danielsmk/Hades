package io.github.danielsmk.hades;

import android.os.Build;
import android.webkit.CookieManager;
import android.webkit.ServiceWorkerClient;
import android.webkit.ServiceWorkerController;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;

import java.io.ByteArrayInputStream;
import java.io.InputStream;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;

/** Browser-process bootstrap state shared only by components in :browser. */
final class BrowserRuntime {
    private static volatile boolean browserProcess;
    private static volatile boolean ready;
    private static volatile String failure = "";
    private static volatile BrowserHttpsTransport transport;
    private static BrowserCookieLease cookieLease;

    private BrowserRuntime() {}

    static void beginBrowserProcess() {
        browserProcess = true;
        ready = false;
        failure = "";
        transport = null;
    }

    static void markReady(BrowserHttpsTransport sharedTransport) {
        if (sharedTransport == null) throw new IllegalArgumentException("transport required");
        transport = sharedTransport;
        ready = true;
        failure = "";
    }

    static void markUnavailable(Throwable cause) {
        ready = false;
        transport = null;
        String message = cause == null ? "pornire incompletă" : cause.getClass().getSimpleName();
        failure = "Browser indisponibil: " + message;
    }

    static boolean isBrowserProcess() { return browserProcess; }
    static boolean isReady() { return ready && transport != null; }
    static String failureMessage() { return failure.isEmpty() ? "Browser indisponibil." : failure; }

    static BrowserHttpsTransport transport() {
        BrowserHttpsTransport current = transport;
        if (!ready || current == null) throw new IllegalStateException("Browser transport not initialized");
        return current;
    }

    static synchronized BrowserCookieLease.Token acquireCookieLease() throws Exception {
        if (Build.VERSION.SDK_INT < 28 || !browserProcess || !isReady()) {
            throw new IllegalStateException("Browser profile is unavailable");
        }
        if (cookieLease == null) {
            cookieLease = new BrowserCookieLease(new BrowserCookieLease.Backend() {
                @Override public boolean getAcceptCookies() { return CookieManager.getInstance().acceptCookie(); }
                @Override public void setAcceptCookies(boolean value) { CookieManager.getInstance().setAcceptCookie(value); }
            }, new BrowserCookieLease.OwnerGuard() {
                @Override public boolean browserProcessContainsOnlyBrowser() {
                    // The :browser process is declared only for BrowserActivity; core's PC WebView stays in :main.
                    return browserProcess && isReady();
                }
            });
        }
        return cookieLease.acquire();
    }

    static WebResourceResponse intercept(WebResourceRequest request) {
        if (request == null || !isReady()) return blocked("Browser transport unavailable");
        try {
            BrowserHttpsTransport.Response response = transport().fetch(
                    request.getUrl().toString(), request.getMethod(), request.getRequestHeaders());
            return toWebResourceResponse(response);
        } catch (Throwable failure) {
            return blocked("Request blocked");
        }
    }

    static WebResourceResponse blocked(String message) {
        Map<String, String> headers = new LinkedHashMap<>();
        headers.put("Content-Type", "text/plain; charset=utf-8");
        headers.put("Cache-Control", "no-store");
        byte[] bytes = new byte[0];
        return new WebResourceResponse("text/plain", "UTF-8", 403, "Forbidden", headers,
                new ByteArrayInputStream(bytes));
    }

    static WebResourceResponse toWebResourceResponse(BrowserHttpsTransport.Response response) {
        if (response == null) {
            return blocked("Request blocked");
        }
        if (response.body == null || response.status < 100 || response.status > 599) {
            closeQuietly(response.body);
            return blocked("Request blocked");
        }
        try {
            return BrowserResponseStream.transfer(response.body, body -> {
                Map<String, String> safe = new LinkedHashMap<>();
                for (Map.Entry<String, String> entry : response.headers.entrySet()) {
                    String key = entry.getKey();
                    String value = entry.getValue();
                    if (key == null || value == null) continue;
                    String lower = key.toLowerCase(Locale.ROOT);
                    if (lower.equals("set-cookie") || lower.equals("set-cookie2")
                            || lower.equals("connection") || lower.equals("transfer-encoding")
                            || lower.equals("content-length") || lower.equals("keep-alive")) continue;
                    if (key.matches("[A-Za-z0-9-]{1,64}") && value.indexOf('\r') < 0 && value.indexOf('\n') < 0) {
                        safe.put(key, value);
                    }
                }
                String type = header(response.headers, "content-type");
                String mime = "text/plain";
                String encoding = "UTF-8";
                if (type != null) {
                    String[] parts = type.split(";");
                    if (!parts[0].trim().isEmpty()) mime = parts[0].trim();
                    for (int i = 1; i < parts.length; i++) {
                        String part = parts[i].trim();
                        int eq = part.indexOf('=');
                        if (eq > 0 && "charset".equalsIgnoreCase(part.substring(0, eq).trim())) {
                            String candidate = part.substring(eq + 1).trim().replace("\"", "");
                            if (candidate.matches("[A-Za-z0-9._-]{1,40}")) encoding = candidate;
                        }
                    }
                }
                int status = response.status;
                return new WebResourceResponse(mime, encoding, status, reason(status), safe, body);
            });
        } catch (Exception failure) {
            return blocked("Request blocked");
        }
    }

    private static void closeQuietly(InputStream stream) {
        if (stream == null) return;
        try { stream.close(); } catch (Exception ignored) { }
    }

    private static String header(Map<String, String> headers, String name) {
        for (Map.Entry<String, String> entry : headers.entrySet()) {
            if (entry.getKey() != null && name.equalsIgnoreCase(entry.getKey())) return entry.getValue();
        }
        return null;
    }

    private static String reason(int status) {
        switch (status) {
            case 200: return "OK";
            case 201: return "Created";
            case 204: return "No Content";
            case 206: return "Partial Content";
            case 301: return "Moved Permanently";
            case 302: return "Found";
            case 303: return "See Other";
            case 304: return "Not Modified";
            case 307: return "Temporary Redirect";
            case 308: return "Permanent Redirect";
            case 400: return "Bad Request";
            case 401: return "Unauthorized";
            case 403: return "Forbidden";
            case 404: return "Not Found";
            case 410: return "Gone";
            case 429: return "Too Many Requests";
            case 500: return "Internal Server Error";
            case 502: return "Bad Gateway";
            case 503: return "Service Unavailable";
            case 504: return "Gateway Timeout";
            default: return status >= 200 && status < 300 ? "OK" : "Request Failed";
        }
    }

    static ServiceWorkerClient failClosedWorkerClient() {
        return new ServiceWorkerClient() {
            @Override public WebResourceResponse shouldInterceptRequest(WebResourceRequest request) {
                return intercept(request);
            }
        };
    }
}
