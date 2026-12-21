package io.github.danielsmk.hades;

import android.app.Application;
import android.os.Build;
import android.webkit.ServiceWorkerController;
import android.webkit.WebView;

/** Installs Browser process isolation and worker interception before Activity WebView creation. */
public final class HadesApplication extends Application {
    @Override
    public void onCreate() {
        super.onCreate();
        if (Build.VERSION.SDK_INT < 28) return;
        String process = Application.getProcessName();
        if (!getPackageName().concat(":browser").equals(process)) return;
        BrowserRuntime.beginBrowserProcess();
        try {
            // This must precede ServiceWorkerController and every Browser WebView initialization.
            WebView.setDataDirectorySuffix("hades_browser_v1");
            BrowserHttpsTransport transport = new BrowserHttpsTransport();
            ServiceWorkerController.getInstance().setServiceWorkerClient(
                    BrowserRuntime.failClosedWorkerClient());
            BrowserRuntime.markReady(transport);
        } catch (Throwable failure) {
            BrowserRuntime.markUnavailable(failure);
        }
    }
}
