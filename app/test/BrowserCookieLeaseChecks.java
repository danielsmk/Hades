package io.github.danielsmk.hades;

public final class BrowserCookieLeaseChecks {
    private static int checks;

    private static void check(boolean condition, String name) {
        checks++;
        if (!condition) throw new AssertionError(name);
    }

    private static final class Store implements BrowserCookieLease.Backend {
        boolean value;
        int sets;
        boolean failFalse;
        boolean failTrue;
        boolean ignoreFalse;
        boolean ignoreTrue;
        Store(boolean initial) { value = initial; }
        @Override public boolean getAcceptCookies() { return value; }
        @Override public void setAcceptCookies(boolean next) {
            sets++;
            if ((next && failTrue) || (!next && failFalse)) throw new IllegalStateException("setter failure");
            if ((next && ignoreTrue) || (!next && ignoreFalse)) return;
            value = next;
        }
    }

    private static BrowserCookieLease lease(Store store, boolean allowed) {
        return new BrowserCookieLease(store, () -> allowed);
    }

    public static void main(String[] args) throws Exception {
        for (boolean initial : new boolean[]{true, false}) {
            Store store = new Store(initial);
            BrowserCookieLease lease = lease(store, true);
            BrowserCookieLease.Token token = lease.acquire();
            check(!store.value && lease.ownerCount() == 1, "disable on acquire " + initial);
            token.close();
            check(store.value == initial && lease.ownerCount() == 0, "exact restore " + initial);
            token.close();
            check(store.sets == 2, "duplicate final release is harmless");
        }

        Store overlapStore = new Store(true);
        BrowserCookieLease overlap = lease(overlapStore, true);
        BrowserCookieLease.Token first = overlap.acquire();
        BrowserCookieLease.Token second = overlap.acquire();
        check(!overlapStore.value && overlap.ownerCount() == 2, "overlapping owners");
        first.close();
        first.close();
        check(!overlapStore.value && overlap.ownerCount() == 1, "duplicate early release harmless");
        second.close();
        check(overlapStore.value && overlapStore.sets == 2, "only last release restores once");

        Store guardStore = new Store(true);
        BrowserCookieLease guarded = lease(guardStore, false);
        try {
            guarded.acquire();
            throw new AssertionError("owner guard should reject");
        } catch (IllegalStateException expected) {
            check(guardStore.value && guardStore.sets == 0 && guarded.ownerCount() == 0,
                    "owner guard precedes mutation");
        }

        Store acquireFailureStore = new Store(true);
        BrowserCookieLease acquireFailure = lease(acquireFailureStore, true);
        acquireFailureStore.failFalse = true;
        try {
            acquireFailure.acquire();
            throw new AssertionError("disable setter failure expected");
        } catch (IllegalStateException expected) {
            check(acquireFailureStore.value && acquireFailure.ownerCount() == 0,
                    "failed acquisition publishes no owner");
        }

        Store silentAcquireStore = new Store(true);
        BrowserCookieLease silentAcquire = lease(silentAcquireStore, true);
        silentAcquireStore.ignoreFalse = true;
        try {
            silentAcquire.acquire();
            throw new AssertionError("silent disable failure expected");
        } catch (IllegalStateException expected) {
            check(silentAcquireStore.value && silentAcquire.ownerCount() == 0
                    && !silentAcquire.isPoisoned(), "silent acquisition failure rolls back exact prior value");
        }

        Store restoreFailureStore = new Store(true);
        BrowserCookieLease restoreFailure = lease(restoreFailureStore, true);
        BrowserCookieLease.Token retryable = restoreFailure.acquire();
        restoreFailureStore.failTrue = true;
        try {
            retryable.close();
            throw new AssertionError("restore setter failure expected");
        } catch (IllegalStateException expected) {
            check(!restoreFailureStore.value && restoreFailure.ownerCount() == 1,
                    "failed restore remains visible and retryable");
            check(restoreFailure.isPoisoned(), "failed restore poisons future acquisitions");
        }
        try {
            restoreFailure.acquire();
            throw new AssertionError("poisoned lease must reject new owner");
        } catch (IllegalStateException expected) {
            check(!restoreFailureStore.value && restoreFailure.ownerCount() == 1,
                    "new owner cannot bypass restore failure");
        }
        restoreFailureStore.failTrue = false;
        retryable.close();
        check(restoreFailureStore.value && restoreFailure.ownerCount() == 0,
                "later cleanup retries exact restore");

        Store silentRestoreStore = new Store(true);
        BrowserCookieLease silentRestore = lease(silentRestoreStore, true);
        BrowserCookieLease.Token silentRetry = silentRestore.acquire();
        silentRestoreStore.ignoreTrue = true;
        try {
            silentRetry.close();
            throw new AssertionError("silent restore failure expected");
        } catch (IllegalStateException expected) {
            check(!silentRestoreStore.value && silentRestore.ownerCount() == 1
                    && silentRestore.isPoisoned(), "silent restoration failure remains visible and retryable");
        }
        silentRestoreStore.ignoreTrue = false;
        silentRetry.close();
        check(silentRestoreStore.value && silentRestore.ownerCount() == 0,
                "retry verifies exact restore after silent failure");

        System.out.println("BrowserCookieLeaseChecks: " + checks + " checks passed");
    }
}
