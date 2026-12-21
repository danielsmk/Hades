package io.github.danielsmk.hades;

import java.util.concurrent.atomic.AtomicReference;

/** Linearization point shared by broker cancellation and the one-shot transport output writer. */
final class BrowserHandoffWriteBoundary {
    interface Writer { void write() throws Exception; }

    private enum State { READY, CANCELLED, COMMITTED, FINISHED }
    private final AtomicReference<State> state = new AtomicReference<>(State.READY);

    /** Returns true only when cancellation atomically wins before the output commit. */
    boolean cancelBeforeWrite() {
        return state.compareAndSet(State.READY, State.CANCELLED);
    }

    /**
     * The successful READY -> COMMITTED transition is the exact one-shot boundary: the writer
     * immediately enters the transport's getOutputStream/body path. A cancellation that wins first
     * prevents any output; a cancellation after commit is best-effort connection disconnection.
     */
    boolean commit(Writer writer) throws Exception {
        if (writer == null || !state.compareAndSet(State.READY, State.COMMITTED)) return false;
        try {
            writer.write();
            return true;
        } finally {
            state.set(State.FINISHED);
        }
    }
}
