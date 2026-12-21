package io.github.danielsmk.hades;

import java.io.IOException;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;

/** Pure-Java checks for the broker guard used by BrowserCaptureService. */
public final class BrowserHandoffBrokerGuardChecks {
    private static int checks;

    public static void main(String[] args) {
        exactCaptureBindsOnePost();
        outputWriteRequiresLiveExactPermit();
        writeCommitWinsAtomicBoundaryRace();
        wrongWindowOrPayloadCannotPost();
        cancellationBlocksCaptureAndPost();
        invalidInputsFailClosed();
        System.out.println("BrowserHandoffBrokerGuardChecks: " + checks + " checks passed");
    }

    private static void outputWriteRequiresLiveExactPermit() {
        BrowserHandoffBrokerGuard guard = new BrowserHandoffBrokerGuard();
        String json = "{\"package_name\":\"io.github.danielsmk.hades\",\"window_id\":12,\"elements\":[]}";
        check(guard.recordCapture("queued-post", 12, json), "write-gate capture setup");
        check(guard.beginPost("queued-post", 12, json), "write-gate post setup");
        final int[] writes = {0};
        try {
            check(!guard.writePost("queued-post", 13, json, () -> writes[0]++),
                    "changed window cannot reach output writer");
            check(!guard.writePost("queued-post", 12, json + " ", () -> writes[0]++),
                    "changed payload cannot reach output writer");
            check(guard.writePost("queued-post", 12, json, () -> writes[0]++),
                    "exact live permit reaches output writer once");
            check(!guard.writePost("queued-post", 12, json, () -> writes[0]++),
                    "output permit cannot be replayed");
        } catch (Exception failure) {
            throw new AssertionError("unexpected write-gate failure", failure);
        }
        check(writes[0] == 1, "exactly one output write occurred");

        BrowserHandoffBrokerGuard cancelled = new BrowserHandoffBrokerGuard();
        String cancelledJson = "{\"package_name\":\"io.github.danielsmk.hades\",\"window_id\":14,\"elements\":[]}";
        check(cancelled.recordCapture("cancel-queued-post", 14, cancelledJson), "cancelled output capture setup");
        check(cancelled.beginPost("cancel-queued-post", 14, cancelledJson), "cancelled output post setup");
        check(cancelled.cancel("cancel-queued-post"), "cancellation wins before output commit");
        try {
            check(!cancelled.writePost("cancel-queued-post", 14, cancelledJson, () -> writes[0]++),
                    "cancellation received before output suppresses writer");
        } catch (Exception failure) {
            throw new AssertionError("unexpected cancelled write-gate failure", failure);
        }
        check(writes[0] == 1, "queued cancellation added zero POST writes");
    }

    /** A deterministic barrier verifies the writer commit is the cancellation linearization point. */
    private static void writeCommitWinsAtomicBoundaryRace() {
        BrowserHandoffBrokerGuard guard = new BrowserHandoffBrokerGuard();
        String id = "barrier-commit";
        String json = "{\"package_name\":\"io.github.danielsmk.hades\",\"window_id\":15,\"elements\":[]}";
        check(guard.recordCapture(id, 15, json), "barrier capture setup");
        check(guard.beginPost(id, 15, json), "barrier post setup");
        CountDownLatch boundaryEntered = new CountDownLatch(1);
        CountDownLatch releaseWriter = new CountDownLatch(1);
        AtomicInteger bodyWrites = new AtomicInteger();
        AtomicReference<Throwable> writerFailure = new AtomicReference<>();
        Thread poster = new Thread(() -> {
            try {
                guard.writePost(id, 15, json, () -> {
                    boundaryEntered.countDown();
                    if (!releaseWriter.await(2, TimeUnit.SECONDS)) throw new IOException("test barrier timed out");
                    bodyWrites.incrementAndGet();
                });
            } catch (Throwable failure) {
                writerFailure.set(failure);
            }
        }, "broker-guard-race-test");
        poster.start();
        try {
            check(boundaryEntered.await(2, TimeUnit.SECONDS), "writer crossed atomic commit into output seam");
            check(!guard.cancel(id), "late cancellation cannot claim to have preempted committed output");
            releaseWriter.countDown();
            poster.join(2000);
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            throw new AssertionError("barrier test interrupted", interrupted);
        } finally {
            releaseWriter.countDown();
        }
        check(!poster.isAlive(), "writer exits after barrier release");
        check(bodyWrites.get() == 1, "committed write executes once after cancellation loses the boundary race");
        check(writerFailure.get() == null, "committed writer completes without test failure");
        check(guard.isCancelled(id), "late cancellation still marks request cancelled for response suppression");
    }

    private static void exactCaptureBindsOnePost() {
        BrowserHandoffBrokerGuard guard = new BrowserHandoffBrokerGuard();
        String id = "one-shot-1";
        String json = "{\"package_name\":\"io.github.danielsmk.hades\",\"window_id\":7,\"elements\":[]}";
        check(guard.mayCapture(id), "fresh request may capture");
        check(guard.recordCapture(id, 7, json), "capture records exact JSON and window");
        check(!guard.mayCapture(id), "same request cannot capture twice");
        check(!guard.beginPost(id, 8, json), "different window cannot post");
        check(guard.beginPost(id, 7, json), "exact capture permits one post");
        check(!guard.beginPost(id, 7, json), "request cannot post twice");
        check(guard.pendingCaptureCount() == 0, "consumed payload is removed");
    }

    private static void wrongWindowOrPayloadCannotPost() {
        BrowserHandoffBrokerGuard guard = new BrowserHandoffBrokerGuard();
        String json = "{\"package_name\":\"io.github.danielsmk.hades\",\"window_id\":9,\"elements\":[]}";
        check(guard.recordCapture("request-a", 9, json), "setup exact capture");
        check(!guard.beginPost("request-a", 9, json + " "), "whitespace-modified payload is not exact capture");
        check(!guard.beginPost("request-a", 10, json), "mismatched accessibility window is rejected");
        check(guard.beginPost("request-a", 9, json), "valid payload remains eligible after non-POST validation rejection");
    }

    private static void cancellationBlocksCaptureAndPost() {
        BrowserHandoffBrokerGuard beforeCapture = new BrowserHandoffBrokerGuard();
        check(beforeCapture.cancel("cancel-before"), "cancel before capture wins");
        check(beforeCapture.isCancelled("cancel-before"), "cancel is retained for request");
        check(!beforeCapture.mayCapture("cancel-before"), "cancel-before-capture blocks capture");
        check(!beforeCapture.recordCapture("cancel-before", 2, "{}"), "cancelled request cannot record capture");

        BrowserHandoffBrokerGuard afterCapture = new BrowserHandoffBrokerGuard();
        check(afterCapture.recordCapture("cancel-after", 3, "{\"elements\":[]}"), "setup capture before cancel");
        check(afterCapture.cancel("cancel-after"), "cancel after capture before POST commit wins");
        check(afterCapture.pendingCaptureCount() == 0, "cancellation discards staged payload");
        check(!afterCapture.beginPost("cancel-after", 3, "{\"elements\":[]}"), "cancel-after-capture blocks POST");
    }

    private static void invalidInputsFailClosed() {
        BrowserHandoffBrokerGuard guard = new BrowserHandoffBrokerGuard();
        check(!guard.mayCapture(null), "null request id rejected");
        check(!guard.recordCapture("", 1, "{}"), "empty request id rejected");
        check(!guard.recordCapture("negative-window", -1, "{}"), "unproven window rejected");
        check(!guard.recordCapture("no-json", 1, ""), "empty capture payload rejected");
    }

    private static void check(boolean condition, String message) {
        checks++;
        if (!condition) throw new AssertionError(message);
    }
}
