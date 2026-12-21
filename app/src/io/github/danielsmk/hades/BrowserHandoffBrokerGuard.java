package io.github.danielsmk.hades;

import java.util.HashMap;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;

/** One-use main-process broker authorization, independent of Android IPC for deterministic checks. */
final class BrowserHandoffBrokerGuard {
    private static final int MAX_REQUEST_ID_CHARS = 128;
    private static final int MAX_SCREEN_JSON_CHARS = 1_048_576;

    private static final class Capture {
        final int windowId;
        final String payload;
        Capture(int window, String json) { windowId = window; payload = json; }
    }

    private static final class PostPermit {
        final Capture capture;
        final BrowserHandoffWriteBoundary boundary = new BrowserHandoffWriteBoundary();
        PostPermit(Capture value) { capture = value; }
    }

    private final Set<String> cancelled = new HashSet<>();
    private final Set<String> usedForCapture = new HashSet<>();
    private final Set<String> usedForPost = new HashSet<>();
    private final Map<String, Capture> captures = new HashMap<>();
    private final Map<String, PostPermit> postPermits = new HashMap<>();

    interface PostWriter { void write() throws Exception; }

    synchronized boolean mayCapture(String requestId) {
        return validRequestId(requestId) && !cancelled.contains(requestId)
                && !usedForCapture.contains(requestId);
    }

    synchronized boolean recordCapture(String requestId, int windowId, String exactJson) {
        if (!mayCapture(requestId) || windowId < 0 || !validPayload(exactJson)) return false;
        usedForCapture.add(requestId);
        captures.put(requestId, new Capture(windowId, exactJson));
        return true;
    }

    /** The POST must match the exact serialized capture and may be authorized only once. */
    synchronized boolean beginPost(String requestId, int windowId, String exactJson) {
        if (!validRequestId(requestId) || cancelled.contains(requestId)
                || usedForPost.contains(requestId) || !validPayload(exactJson)) return false;
        Capture capture = captures.get(requestId);
        if (capture == null || capture.windowId != windowId || !capture.payload.equals(exactJson)) return false;
        usedForPost.add(requestId);
        captures.remove(requestId);
        postPermits.put(requestId, new PostPermit(capture));
        return true;
    }

    /**
     * Commit the exact window/payload permit at the same atomic boundary used by cancellation.
     * The writer is the production transport's getOutputStream/body operation, not an executor task.
     */
    boolean writePost(String requestId, int windowId, String exactJson, PostWriter writer)
            throws Exception {
        final PostPermit permit;
        synchronized (this) {
            if (!validRequestId(requestId) || cancelled.contains(requestId) || writer == null) return false;
            permit = postPermits.get(requestId);
            if (permit == null || permit.capture.windowId != windowId
                    || !permit.capture.payload.equals(exactJson)) return false;
        }
        try {
            return permit.boundary.commit(writer::write);
        } finally {
            synchronized (this) {
                if (postPermits.get(requestId) == permit) postPermits.remove(requestId);
            }
        }
    }

    /**
     * Cancel the request. A true result means cancellation won before output was committed; a
     * false result means the body writer had already crossed its atomic boundary.
     */
    synchronized boolean cancel(String requestId) {
        if (!validRequestId(requestId)) return false;
        cancelled.add(requestId);
        captures.remove(requestId);
        PostPermit permit = postPermits.remove(requestId);
        if (permit != null) return permit.boundary.cancelBeforeWrite();
        return !usedForPost.contains(requestId);
    }

    synchronized boolean isCancelled(String requestId) {
        return !validRequestId(requestId) || cancelled.contains(requestId);
    }

    synchronized int pendingCaptureCount() { return captures.size(); }

    private static boolean validRequestId(String value) {
        return value != null && !value.trim().isEmpty() && value.length() <= MAX_REQUEST_ID_CHARS;
    }

    private static boolean validPayload(String value) {
        return value != null && !value.isEmpty() && value.length() <= MAX_SCREEN_JSON_CHARS;
    }
}
