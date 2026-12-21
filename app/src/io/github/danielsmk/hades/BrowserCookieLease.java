package io.github.danielsmk.hades;

import java.util.IdentityHashMap;
import java.util.Map;

/** Process-wide cookie setting lease. Failed restoration is surfaced and blocks new leases. */
public final class BrowserCookieLease {
    public interface Backend {
        boolean getAcceptCookies() throws Exception;
        void setAcceptCookies(boolean value) throws Exception;
    }

    public interface OwnerGuard {
        boolean browserProcessContainsOnlyBrowser() throws Exception;
    }

    private final Backend backend;
    private final OwnerGuard guard;
    private final Map<Token, Boolean> live = new IdentityHashMap<>();
    private boolean active;
    private boolean baseline;
    private boolean poisoned;

    public BrowserCookieLease(Backend backend, OwnerGuard guard) {
        if (backend == null || guard == null) throw new IllegalArgumentException("backend and guard required");
        this.backend = backend;
        this.guard = guard;
    }

    public synchronized Token acquire() throws Exception {
        if (poisoned) throw new IllegalStateException("cookie lease restoration previously failed");
        if (!active) {
            if (!guard.browserProcessContainsOnlyBrowser()) {
                throw new IllegalStateException("unrelated WebView owner in Browser process");
            }
            boolean prior = backend.getAcceptCookies();
            try {
                backend.setAcceptCookies(false);
                if (backend.getAcceptCookies()) throw new IllegalStateException("cookie disable did not take effect");
            } catch (Exception failure) {
                try {
                    backend.setAcceptCookies(prior);
                    if (backend.getAcceptCookies() != prior) {
                        throw new IllegalStateException("cookie rollback did not restore prior value");
                    }
                } catch (Exception rollbackFailure) {
                    poisoned = true;
                    failure.addSuppressed(rollbackFailure);
                }
                throw new IllegalStateException("cookie setting could not be disabled", failure);
            }
            baseline = prior;
            active = true;
        }
        Token token = new Token(this);
        live.put(token, Boolean.TRUE);
        return token;
    }

    private synchronized void release(Token token) throws Exception {
        if (!live.containsKey(token)) return;
        if (live.size() == 1 && active) {
            try {
                backend.setAcceptCookies(baseline);
                if (backend.getAcceptCookies() != baseline) {
                    throw new IllegalStateException("cookie setting restoration did not take effect");
                }
                active = false;
                live.remove(token);
            } catch (Exception failure) {
                // Keep the owner token live so a later lifecycle cleanup can retry restoration.
                poisoned = true;
                throw new IllegalStateException("cookie setting restoration failed", failure);
            }
        } else {
            live.remove(token);
        }
    }

    public synchronized int ownerCount() { return live.size(); }
    public synchronized boolean isPoisoned() { return poisoned; }

    public static final class Token implements AutoCloseable {
        private final BrowserCookieLease lease;
        private boolean released;

        private Token(BrowserCookieLease lease) { this.lease = lease; }

        @Override public synchronized void close() throws Exception {
            if (released) return;
            lease.release(this);
            released = true;
        }

        public synchronized boolean isReleased() { return released; }
    }
}
