package io.github.danielsmk.hades;

import java.io.InputStream;

/** Transfers a response body only when its consumer is constructed successfully. */
final class BrowserResponseStream {
    interface Consumer<T> {
        T create(InputStream body) throws Exception;
    }

    private BrowserResponseStream() {}

    static <T> T transfer(InputStream body, Consumer<T> consumer) throws Exception {
        if (body == null || consumer == null) throw new IllegalArgumentException("body and consumer required");
        try {
            T result = consumer.create(body);
            if (result == null) throw new IllegalStateException("response consumer returned null");
            return result;
        } catch (Exception failure) {
            closeQuietly(body);
            throw failure;
        } catch (Error fatal) {
            closeQuietly(body);
            throw fatal;
        }
    }

    private static void closeQuietly(InputStream body) {
        try { body.close(); } catch (Exception ignored) { }
    }
}
