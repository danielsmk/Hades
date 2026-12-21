package io.github.danielsmk.hades;

import java.net.URI;
import java.util.concurrent.atomic.AtomicLong;

/** Deterministic one-page consent state machine; UI provenance is supplied by BrowserActivity. */
final class BrowserHandoffPolicy {
    static final class Snapshot {
        final Object button;
        final Object window;
        final String url;
        final long navigationEpoch;
        final int accessibilityWindowId;
        final boolean resumed;
        final boolean focused;
        final boolean pageReady;
        final boolean buttonAttached;
        final boolean buttonOutsideWebView;

        Snapshot(Object button, Object window, String url, long navigationEpoch,
                 int accessibilityWindowId, boolean resumed, boolean focused,
                 boolean pageReady, boolean buttonAttached, boolean buttonOutsideWebView) {
            this.button = button;
            this.window = window;
            this.url = url == null ? "" : url;
            this.navigationEpoch = navigationEpoch;
            this.accessibilityWindowId = accessibilityWindowId;
            this.resumed = resumed;
            this.focused = focused;
            this.pageReady = pageReady;
            this.buttonAttached = buttonAttached;
            this.buttonOutsideWebView = buttonOutsideWebView;
        }
    }

    static final class Token {
        final long id;
        final Object button;
        final Object window;
        final String url;
        final String origin;
        final long navigationEpoch;
        final int accessibilityWindowId;
        private boolean captureStarted;
        private boolean captureCompleted;
        private boolean postStarted;
        private boolean revoked;

        private Token(long id, Snapshot snapshot) {
            this.id = id;
            this.button = snapshot.button;
            this.window = snapshot.window;
            this.url = snapshot.url;
            this.origin = originOf(snapshot.url);
            this.navigationEpoch = snapshot.navigationEpoch;
            this.accessibilityWindowId = snapshot.accessibilityWindowId;
        }
    }

    private final AtomicLong ids = new AtomicLong();
    private Token active;

    /** Called only by the direct listener attached to the retained native Button. */
    synchronized Token acceptNativeListener(Object clickedView, Object retainedButton,
                                            Snapshot snapshot) {
        if (clickedView == null || retainedButton == null || clickedView != retainedButton
                || snapshot == null || snapshot.button != retainedButton
                || !eligible(snapshot)) return null;
        if (active != null && !active.revoked) return null;
        active = new Token(ids.incrementAndGet(), snapshot);
        return active;
    }

    /** Consume the single capture allowance after an immediate live-state recheck. */
    synchronized boolean beginCapture(Token token, Object retainedButton, Snapshot current) {
        if (!isCurrent(token) || token.captureStarted) return false;
        if (!matches(token, retainedButton, current)) {
            revoke(token);
            return false;
        }
        token.captureStarted = true;
        return true;
    }

    /** Mark a successful, window-bound accessibility read; no page or virtual-node callback exists. */
    synchronized boolean completeCapture(Token token, int capturedWindowId) {
        if (!isCurrent(token) || !token.captureStarted || token.captureCompleted) return false;
        if (capturedWindowId != token.accessibilityWindowId) {
            revoke(token);
            return false;
        }
        token.captureCompleted = true;
        return true;
    }

    /** Consume the single POST allowance after another immediate foreground/window/URL check. */
    synchronized boolean beginPost(Token token, Object retainedButton, Snapshot current) {
        if (!isCurrent(token) || !token.captureCompleted || token.postStarted) return false;
        if (!matches(token, retainedButton, current)) {
            revoke(token);
            return false;
        }
        token.postStarted = true;
        return true;
    }

    synchronized boolean isActive(Token token) {
        return isCurrent(token);
    }

    synchronized void revoke(Token token) {
        if (token == null) return;
        token.revoked = true;
        if (active == token) active = null;
    }

    synchronized void revokeAll() {
        if (active != null) {
            active.revoked = true;
            active = null;
        }
    }

    synchronized void finish(Token token) {
        if (token != null && active == token) {
            token.revoked = true;
            active = null;
        }
    }

    private boolean isCurrent(Token token) {
        return token != null && active == token && !token.revoked;
    }

    private static boolean matches(Token token, Object retainedButton, Snapshot current) {
        return current != null && retainedButton != null && retainedButton == token.button
                && current.button == token.button && current.window == token.window
                && current.navigationEpoch == token.navigationEpoch
                && current.accessibilityWindowId == token.accessibilityWindowId
                && token.url.equals(current.url) && eligible(current);
    }

    private static boolean eligible(Snapshot snapshot) {
        if (snapshot.button == null || snapshot.window == null || snapshot.accessibilityWindowId < 0
                || !snapshot.resumed || !snapshot.focused || !snapshot.pageReady
                || !snapshot.buttonAttached || !snapshot.buttonOutsideWebView) return false;
        try {
            URI uri = new URI(snapshot.url);
            String scheme = uri.getScheme();
            return "https".equalsIgnoreCase(scheme) && uri.getHost() != null
                    && uri.getUserInfo() == null && (uri.getPort() == -1 || uri.getPort() == 443);
        } catch (Exception invalid) {
            return false;
        }
    }

    static String originOf(String rawUrl) {
        if (rawUrl == null) return "";
        try {
            URI uri = new URI(rawUrl);
            String scheme = uri.getScheme();
            String host = uri.getHost();
            if (scheme == null || host == null) return "";
            int port = uri.getPort();
            return scheme.toLowerCase(java.util.Locale.ROOT) + "://" + host.toLowerCase(java.util.Locale.ROOT)
                    + (port == -1 || port == 443 ? "" : ":" + port);
        } catch (Exception invalid) {
            return "";
        }
    }
}
