package io.github.danielsmk.hades;

import android.app.Service;
import android.content.Intent;
import android.os.Bundle;
import android.os.IBinder;
import android.os.Handler;
import android.os.Looper;
import android.os.Message;
import android.os.Messenger;
import android.os.RemoteException;
import android.os.ResultReceiver;

import org.json.JSONObject;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.atomic.AtomicBoolean;

/** Internal main-process bridge to the existing Accessibility service and paired Hades endpoint. */
public final class BrowserCaptureService extends Service {
    static final String EXTRA_RECEIVER = "receiver";
    static final String EXTRA_REQUEST_ID = "request_id";
    static final String EXTRA_WINDOW_ID = "window_id";
    static final String EXTRA_SCREEN_JSON = "screen_json";
    static final int RESULT_PROBE = 1;
    static final int RESULT_CAPTURE = 2;
    static final int RESULT_POST = 3;
    static final int RESULT_FAILURE = 4;
    private static final int MSG_PROBE = 11;
    private static final int MSG_CAPTURE = 12;
    private static final int MSG_POST = 13;
    private static final int MSG_CANCEL = 14;

    private final ExecutorService poster = Executors.newSingleThreadExecutor(r -> {
        Thread t = new Thread(r, "hades-browser-screen-post");
        t.setDaemon(true);
        return t;
    });
    private final Map<String, PostJob> jobs = new ConcurrentHashMap<>();
    private final BrowserHandoffBrokerGuard requestGuard = new BrowserHandoffBrokerGuard();
    private Messenger messenger;

    @Override
    public void onCreate() {
        super.onCreate();
        messenger = new Messenger(new IncomingHandler(this));
    }

    static void requestProbe(Messenger broker, ResultReceiver receiver) throws RemoteException {
        Bundle data = new Bundle();
        data.putParcelable(EXTRA_RECEIVER, receiver);
        broker.send(message(MSG_PROBE, data));
    }

    static void requestCapture(Messenger broker, String requestId, int expectedWindowId,
                               ResultReceiver receiver) throws RemoteException {
        Bundle data = new Bundle();
        data.putString(EXTRA_REQUEST_ID, requestId);
        data.putInt(EXTRA_WINDOW_ID, expectedWindowId);
        data.putParcelable(EXTRA_RECEIVER, receiver);
        broker.send(message(MSG_CAPTURE, data));
    }

    static void requestPost(Messenger broker, String requestId, int expectedWindowId,
                            String screenJson, ResultReceiver receiver) throws RemoteException {
        Bundle data = new Bundle();
        data.putString(EXTRA_REQUEST_ID, requestId);
        data.putInt(EXTRA_WINDOW_ID, expectedWindowId);
        data.putString(EXTRA_SCREEN_JSON, screenJson == null ? "" : screenJson);
        data.putParcelable(EXTRA_RECEIVER, receiver);
        broker.send(message(MSG_POST, data));
    }

    static void cancel(Messenger broker, String requestId) throws RemoteException {
        if (requestId == null || requestId.isEmpty()) return;
        Bundle data = new Bundle();
        data.putString(EXTRA_REQUEST_ID, requestId);
        broker.send(message(MSG_CANCEL, data));
    }

    private static Message message(int what, Bundle data) {
        Message message = Message.obtain(null, what);
        message.setData(data);
        return message;
    }

    @Override
    public IBinder onBind(Intent intent) {
        return messenger.getBinder();
    }

    private void handleMessage(Message message) {
        Bundle data = message.getData();
        data.setClassLoader(BrowserCaptureService.class.getClassLoader());
        ResultReceiver receiver = data.getParcelable(EXTRA_RECEIVER);
        String requestId = data.getString(EXTRA_REQUEST_ID);
        int windowId = data.getInt(EXTRA_WINDOW_ID, -1);
        if (message.what == MSG_PROBE) {
            answerProbe(receiver);
        } else if (message.what == MSG_CAPTURE) {
            answerCapture(requestId, windowId, receiver);
        } else if (message.what == MSG_POST) {
            startPost(requestId, windowId, data.getString(EXTRA_SCREEN_JSON), receiver);
        } else if (message.what == MSG_CANCEL) {
            cancelRequest(requestId);
        } else {
            sendFailure(receiver, "Cerere internă necunoscută.");
        }
    }

    private void answerProbe(ResultReceiver receiver) {
        HadesAccessibilityService service = HadesAccessibilityService.instance;
        JSONObject proof = service == null ? null : service.probeBrowserWindow();
        if (proof == null || !getPackageName().equals(proof.optString("package_name", ""))) {
            sendFailure(receiver, "Fereastra Browser nu este activă.");
            return;
        }
        Bundle data = new Bundle();
        data.putString("package_name", proof.optString("package_name", ""));
        data.putInt(EXTRA_WINDOW_ID, proof.optInt("window_id", -1));
        data.putBoolean("paired", Status.paired(this));
        data.putBoolean("secure_handoff_endpoint", BrowserHandoffTransport.isSecureBaseUrl(Status.baseUrl(this)));
        if (receiver != null) receiver.send(RESULT_PROBE, data);
    }

    private void answerCapture(String requestId, int expectedWindowId, ResultReceiver receiver) {
        if (!requestGuard.mayCapture(requestId)) {
            sendFailure(receiver, "Captura a fost anulată.");
            return;
        }
        HadesAccessibilityService service = HadesAccessibilityService.instance;
        JSONObject screen = service == null ? null : service.readBrowserScreenJson(expectedWindowId);
        if (screen == null || !getPackageName().equals(screen.optString("package_name", ""))
                || screen.optInt("window_id", -1) != expectedWindowId) {
            sendFailure(receiver, "Fereastra Browser s-a schimbat; captura a fost anulată.");
            return;
        }
        if (requestGuard.isCancelled(requestId)) {
            sendFailure(receiver, "Captura a fost anulată.");
            return;
        }
        String payload = screen.toString();
        if (!requestGuard.recordCapture(requestId, expectedWindowId, payload)) {
            sendFailure(receiver, "Captura duplicată, anulată sau invalidă a fost respinsă.");
            return;
        }
        Bundle data = new Bundle();
        data.putString(EXTRA_REQUEST_ID, requestId);
        data.putInt(EXTRA_WINDOW_ID, expectedWindowId);
        data.putString(EXTRA_SCREEN_JSON, payload);
        if (receiver != null) receiver.send(RESULT_CAPTURE, data);
    }

    private void startPost(String requestId, int expectedWindowId, String json,
                           ResultReceiver receiver) {
        if (requestGuard.isCancelled(requestId) || json == null) {
            sendFailure(receiver, "Trimiterea a fost anulată.");
            return;
        }
        final JSONObject screen;
        try {
            screen = new JSONObject(json);
        } catch (Exception malformed) {
            sendFailure(receiver, "Datele capturate nu sunt valide.");
            return;
        }
        if (!getPackageName().equals(screen.optString("package_name", ""))
                || screen.optInt("window_id", -1) != expectedWindowId
                || screen.optJSONArray("elements") == null) {
            sendFailure(receiver, "Fereastra capturată nu corespunde Browser-ului.");
            return;
        }
        if (!requestGuard.beginPost(requestId, expectedWindowId, json)) {
            sendFailure(receiver, "POST-ul nu corespunde capturii unice sau a fost deja folosit.");
            return;
        }
        final PostJob job = new PostJob(requestId, expectedWindowId, receiver, json);
        PostJob previous = jobs.putIfAbsent(requestId, job);
        if (previous != null || requestGuard.isCancelled(requestId)) {
            jobs.remove(requestId, job);
            sendFailure(receiver, "Trimiterea duplicată sau anulată a fost respinsă.");
            return;
        }
        poster.execute(() -> runPost(job));
    }

    private void runPost(PostJob job) {
        String result = postScreen(job);
        if (!job.cancelled.get() && jobs.get(job.requestId) == job && job.receiver != null) {
            Bundle data = new Bundle();
            data.putString("result", result);
            job.receiver.send(RESULT_POST, data);
        }
        jobs.remove(job.requestId, job);
    }

    private String postScreen(PostJob job) {
        if (job.cancelled.get() || requestGuard.isCancelled(job.requestId)) return "eroare: anulată";
        if (!BrowserHandoffTransport.isSecureBaseUrl(Status.baseUrl(this))) {
            return "eroare: endpoint HTTPS Hades valid necesar; captura nu a fost trimisă";
        }
        if (!Status.paired(this)) return "eroare: fă pairing întâi";
        try {
            return BrowserHandoffTransport.post(
                    Status.baseUrl(this),
                    () -> Status.token(this),
                    job.payload,
                    BrowserHandoffTransport.httpsConnector(),
                    (payload, writer) -> requestGuard.writePost(job.requestId, job.windowId,
                            payload, writer::write),
                    () -> job.cancelled.get() || requestGuard.isCancelled(job.requestId),
                    connection -> {
                        job.connection = connection;
                        if (job.cancelled.get() || requestGuard.isCancelled(job.requestId)) {
                            connection.disconnect();
                        }
                    });
        } finally {
            job.connection = null;
        }
    }

    private void cancelRequest(String requestId) {
        if (requestId == null || requestId.isEmpty()) return;
        // Cancel the exact one-shot permit immediately; never queue invalidation behind network I/O.
        requestGuard.cancel(requestId);
        PostJob job = jobs.get(requestId);
        if (job != null) job.cancel();
    }

    private void sendFailure(ResultReceiver receiver, String message) {
        if (receiver == null) return;
        Bundle data = new Bundle();
        data.putString("error", message);
        receiver.send(RESULT_FAILURE, data);
    }

    @Override
    public void onDestroy() {
        for (PostJob job : jobs.values()) cancelRequest(job.requestId);
        poster.shutdownNow();
        super.onDestroy();
    }

    private static final class PostJob {
        final String requestId;
        final int windowId;
        final ResultReceiver receiver;
        final String payload;
        final AtomicBoolean cancelled = new AtomicBoolean(false);
        volatile BrowserHandoffTransport.Connection connection;

        PostJob(String id, int expectedWindowId, ResultReceiver resultReceiver, String json) {
            requestId = id;
            windowId = expectedWindowId;
            receiver = resultReceiver;
            payload = json;
        }

        void cancel() {
            cancelled.set(true);
            BrowserHandoffTransport.Connection active = connection;
            if (active != null) active.disconnect();
        }
    }

    private static final class IncomingHandler extends Handler {
        private final java.lang.ref.WeakReference<BrowserCaptureService> service;

        IncomingHandler(BrowserCaptureService owner) {
            super(Looper.getMainLooper());
            service = new java.lang.ref.WeakReference<>(owner);
        }

        @Override public void handleMessage(Message message) {
            BrowserCaptureService target = service.get();
            if (target != null) target.handleMessage(message);
        }
    }
}
